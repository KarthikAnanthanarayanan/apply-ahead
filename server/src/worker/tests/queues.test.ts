import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { PgBoss, type ConstructorOptions, type JobWithMetadata } from "pg-boss";
import { settings } from "../../../../database/env.js";
import {
  PARSE_RESUME,
  SCORE_MATCHES,
  QUEUE_SETTINGS,
  SCHEDULES,
  SCHEDULE_TIME_ZONE,
  SYNC_JOBS_QUEUES,
  EMBED_JOBS,
  NOTIFY_POLLING_SECONDS,
  WORKER_BOSS_OPTIONS,
} from "../queues.js";
import { queueEmbeddingIfSyncsDone, runStep } from "../boss.js";
import { isScoring, queueForUser, scoreIfStale } from "../userJobs.js";
import { countUnfinishedJobs, newestUserJobFailed } from "../../../../database/queries/pgboss.js";

describe("Gemini steps' expiry", () => {
  it("outlasts a step's worst case, so pg-boss never starts it again while it's still running", () => {
    const geminiWorstMs = 4 * settings.geminiRequestTimeoutMs + (2_000 + 4_000 + 8_000) * 1.25;
    const extractionMs = 30_000;
    assert.ok(QUEUE_SETTINGS[PARSE_RESUME]!.expireInSeconds! * 1000 > geminiWorstMs + extractionMs);
    assert.ok(QUEUE_SETTINGS[SCORE_MATCHES]!.expireInSeconds! * 1000 > geminiWorstMs);
  });
});

describe("finished jobs kept", () => {
  it("are two days of sync jobs, while a user's scoring runs keep pg-boss's default for lastScoringFailed", () => {
    for (const queue of Object.values(SYNC_JOBS_QUEUES)) assert.equal(QUEUE_SETTINGS[queue]!.deleteAfterSeconds, 2 * 24 * 60 * 60);
    assert.equal(QUEUE_SETTINGS[SCORE_MATCHES]!.deleteAfterSeconds, undefined);
  });
});

// How many instants on each local date in timeZone show hour:minute, over the two years from start.
function timesShownPerDay(hour: number, minute: number, timeZone: string, start: number): Map<string, number> {
  const format = new Intl.DateTimeFormat("en-AU", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const shown = new Map<string, number>();
  for (let time = start; time < start + 2 * 366 * 24 * 60 * 60_000; time += 60_000) {
    const parts = Object.fromEntries(format.formatToParts(time).map((part) => [part.type, part.value]));
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    shown.set(date, (shown.get(date) ?? 0) + (Number(parts.hour) === hour && Number(parts.minute) === minute ? 1 : 0));
  }
  return shown;
}

describe("schedules", () => {
  it("start at a local time that happens exactly once every day, daylight saving changes included", () => {
    for (const cron of Object.values(SCHEDULES)) {
      const [minute, hour] = cron.split(" ").map(Number);
      const shown = timesShownPerDay(hour!, minute!, SCHEDULE_TIME_ZONE, Date.UTC(2026, 0, 1));
      // The first and last days are only partly covered.
      const wrong = [...shown].slice(1, -1).filter(([, count]) => count !== 1);
      assert.deepEqual(wrong, [], `${cron} is skipped or repeated on these days`);
    }
  });
});

// A pg-boss of the test's own on the database, without maintenance or schedules.
async function newBoss(options: Partial<ConstructorOptions> = {}) {
  const boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, max: 2, supervise: false, schedule: false, ...options });
  boss.on("error", () => {});
  await boss.start();
  return boss;
}

// Creates a real queue the way the worker does, unless the database has it.
async function ensureQueue(boss: PgBoss, name: string) {
  if (!(await boss.getQueue(name))) await boss.createQueue(name, QUEUE_SETTINGS[name]!);
}

// Deletes the jobs of these users in a queue.
function deleteUserJobs(boss: PgBoss, queue: string, userIds: string[]) {
  return boss.getDb().executeSql("delete from pgboss.job where name = $1 and data->>'userId' = any($2)", [queue, userIds]);
}

// How many jobs of this name pg-boss holds.
async function jobCount(boss: PgBoss, name: string) {
  return ((await boss.getDb().executeSql("select count(*)::int as n from pgboss.job where name = $1", [name])).rows[0] as { n: number }).n;
}

// Two workers (two pg-boss instances) against the real sync and embed queues, skipped while they hold jobs of their own.
describe("queueEmbeddingIfSyncsDone", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const sync = SYNC_JOBS_QUEUES.greenhouse;
  const syncQueues = Object.values(SYNC_JOBS_QUEUES);
  const bosses: PgBoss[] = [];
  let busy = false;

  before(async () => {
    bosses.push(await newBoss(), await newBoss());
    for (const queue of [...syncQueues, EMBED_JOBS]) await ensureQueue(bosses[0]!, queue);
    busy = (await countUnfinishedJobs(bosses[0]!.getDb(), [...syncQueues, EMBED_JOBS])) > 0;
  });

  after(async () => {
    await bosses[0]!.getDb().executeSql("delete from pgboss.job where name = $1 and data->>'test' = 'true'", [sync]);
    for (const boss of bosses) await boss.stop({ graceful: false });
  });

  // Two sync jobs on their last attempt (retryLimit 0), as when the worker calls this after a failure.
  function insertSyncs(boss: PgBoss) {
    const job = (key: string) => ({ data: { test: true }, singletonKey: `company:test-${key}-${randomUUID()}`, retryLimit: 0 });
    return boss.insert(sync, [job("a"), job("b")]);
  }

  it("queues embedding once when the last two syncs finish together on different workers", async (t) => {
    if (busy) return t.skip("the sync or embed queues hold jobs");
    await insertSyncs(bosses[0]!);
    // Each worker takes one job, so both are active before either finishes.
    const [[first], [second]] = [await bosses[0]!.fetch(sync), await bosses[1]!.fetch(sync)];
    assert.ok(first && second);
    const queued = await Promise.all([
      queueEmbeddingIfSyncsDone(bosses[0]!, { ...first, name: sync }, null),
      queueEmbeddingIfSyncsDone(bosses[1]!, { ...second, name: sync }, new Error("board down")),
    ]);
    await bosses[0]!.deleteAllJobs(EMBED_JOBS);
    assert.deepEqual(queued.toSorted(), [false, true]);
  });

  it("waits while another sync is still running", async (t) => {
    if (busy) return t.skip("the sync or embed queues hold jobs");
    await insertSyncs(bosses[0]!);
    const [[first]] = [await bosses[0]!.fetch(sync)];
    const queued = await queueEmbeddingIfSyncsDone(bosses[0]!, { ...first!, name: sync }, null);
    await bosses[0]!.getDb().executeSql("delete from pgboss.job where name = $1 and data->>'test' = 'true'", [sync]);
    assert.equal(queued, false);
    assert.equal(await jobCount(bosses[0]!, EMBED_JOBS), 0);
  });
});

describe("a parse queued", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("wakes an idle parse worker at once through LISTEN/NOTIFY, long before its next poll", async () => {
    assert.equal(QUEUE_SETTINGS[PARSE_RESUME]!.notify, true);
    const worker = await newBoss(WORKER_BOSS_OPTIONS);
    const api = await newBoss(); // the API sends without listening, as the API's pg-boss does
    const queue = `test-parse-${randomUUID().slice(0, 8)}`;
    try {
      await worker.createQueue(queue, QUEUE_SETTINGS[PARSE_RESUME]!);
      let sentAt = 0;
      const picked = new Promise<number>((resolve) =>
        worker.work(
          queue,
          { pollingIntervalSeconds: 30, notifyPollingIntervalSeconds: NOTIFY_POLLING_SECONDS, localConcurrency: 3 },
          async () => {
            resolve(Date.now() - sentAt);
          },
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 1500)); // the workers' first fetch finds nothing; they wait
      sentAt = Date.now();
      await api.send(queue, {});
      const waited = await picked;
      assert.ok(waited < 1500, `picked up after ${waited}ms`);
    } finally {
      await worker.deleteQueue(queue).catch(() => {});
      for (const boss of [worker, api]) await boss.stop({ graceful: false });
    }
  });
});

function setJobState(boss: PgBoss, jobId: string | null, state: string) {
  return boss.getDb().executeSql("update pgboss.job set state = $2::pgboss.job_state where id = $1", [jobId, state]);
}

// The data of a user's jobs in the queue.
async function userJobs(boss: PgBoss, queue: string, userId: string) {
  return (await boss.getDb().executeSql("select data from pgboss.job where name = $1 and data->>'userId' = $2", [queue, userId])).rows;
}

describe("queueForUser, scoring", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const queue = `test-score-${randomUUID().slice(0, 8)}`;
  let boss: PgBoss;

  before(async () => {
    boss = await newBoss();
    await boss.createQueue(queue, { policy: "stately" });
  });

  after(async () => {
    await boss.deleteQueue(queue);
    await boss.stop({ graceful: false });
  });

  it("turns a waiting incremental run into a full one when the user confirms", async () => {
    await boss.send(queue, { userId: "u1", incremental: true }, { singletonKey: "user:u1" });
    await queueForUser(boss, queue, { userId: "u1" });
    assert.deepEqual(await userJobs(boss, queue, "u1"), [{ data: { userId: "u1" } }]);
  });

  it("starts a run straight away, and keeps one waiting run when the user saves again", async () => {
    await queueForUser(boss, queue, { userId: "u4" });
    await queueForUser(boss, queue, { userId: "u4" });
    const { rows } = await boss
      .getDb()
      .executeSql("select start_after <= now() as now from pgboss.job where name = $1 and data->>'userId' = 'u4'", [queue]);
    assert.deepEqual(rows, [{ now: true }]);
  });

  it("says a user is being scored while their job is queued or running, and not once it's done", async () => {
    const [scored, other] = [`test-${randomUUID()}`, `test-${randomUUID()}`];
    await ensureQueue(boss, SCORE_MATCHES);
    try {
      const id = await boss.send(SCORE_MATCHES, { userId: scored }, { singletonKey: `user:${scored}` });
      assert.equal(await isScoring(boss, scored), true);
      assert.equal(await isScoring(boss, other), false);
      await setJobState(boss, id, "active");
      assert.equal(await isScoring(boss, scored), true);
      await setJobState(boss, id, "completed");
      assert.equal(await isScoring(boss, scored), false);
    } finally {
      await deleteUserJobs(boss, SCORE_MATCHES, [scored]);
    }
  });

  it("says a user's last run failed only while their newest job is the failed one", async () => {
    assert.equal(await newestUserJobFailed(boss.getDb(), queue, "u5"), false, "no run yet");
    const first = await boss.send(queue, { userId: "u5" }, { singletonKey: "user:u5" });
    await setJobState(boss, first, "failed");
    assert.equal(await newestUserJobFailed(boss.getDb(), queue, "u5"), true);
    assert.equal(await newestUserJobFailed(boss.getDb(), queue, "u6"), false, "another user's failure");
    const second = await boss.send(queue, { userId: "u5" }, { singletonKey: "user:u5" });
    assert.equal(await newestUserJobFailed(boss.getDb(), queue, "u5"), false, "a run queued after it");
    await setJobState(boss, second, "completed");
    assert.equal(await newestUserJobFailed(boss.getDb(), queue, "u5"), false, "a run that finished after it");
  });
});

describe("scoreIfStale", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const [s1, s2, s3] = [1, 2, 3].map(() => `test-${randomUUID()}`) as [string, string, string];
  let boss: PgBoss;

  before(async () => {
    boss = await newBoss();
    await ensureQueue(boss, SCORE_MATCHES);
  });

  after(async () => {
    await deleteUserJobs(boss, SCORE_MATCHES, [s1, s2, s3]);
    await boss.stop({ graceful: false });
  });

  it("queues an incremental run for a user whose matches are stale", async () => {
    assert.equal(await scoreIfStale(boss, s1, async () => true), true);
    assert.deepEqual(await userJobs(boss, SCORE_MATCHES, s1), [{ data: { userId: s1, incremental: true } }]);
  });

  it("queues nothing for a user whose matches are up to date", async () => {
    assert.equal(await scoreIfStale(boss, s2, async () => false), false);
    assert.deepEqual(await userJobs(boss, SCORE_MATCHES, s2), []);
  });

  it("queues one run however many tabs open at once, and none while one is queued or going", async () => {
    let checked = 0;
    assert.deepEqual(await Promise.all([1, 2, 3].map(() => scoreIfStale(boss, s3, async () => (checked++, true)))), [true, true, true]);
    assert.equal((await userJobs(boss, SCORE_MATCHES, s3)).length, 1);
    const before = checked;
    assert.equal(await scoreIfStale(boss, s3, async () => (checked++, true)), true);
    assert.equal(checked, before, "a run already queued isn't checked again");
    assert.equal((await userJobs(boss, SCORE_MATCHES, s3)).length, 1);
  });
});

function attempt(retryCount: number) {
  return { name: "embed-jobs", retryCount, retryLimit: 1 } as JobWithMetadata<unknown>;
}

async function quietly(run: () => Promise<void>) {
  const error = console.error;
  console.error = () => {};
  try {
    await run();
  } finally {
    console.error = error;
  }
}

describe("runStep", () => {
  it("queues the next step after the step succeeds", async () => {
    const queued: unknown[] = [];
    await runStep(
      attempt(0),
      async () => {},
      async (error) => queued.push(error),
    );
    assert.deepEqual(queued, [null]);
  });

  it("rethrows a failure with a retry left, so pg-boss retries it, and queues nothing", async () => {
    const queued: unknown[] = [];
    await quietly(() =>
      assert.rejects(
        runStep(
          attempt(0),
          async () => {
            throw new Error("Gemini 503");
          },
          async (error) => queued.push(error),
        ),
        /Gemini 503/,
      ),
    );
    assert.deepEqual(queued, []);
  });

  it("queues the next step with the error when the last attempt fails, and still rethrows it", async () => {
    const queued: unknown[] = [];
    await quietly(() =>
      assert.rejects(
        runStep(
          attempt(1),
          async () => {
            throw new Error("Gemini 503");
          },
          async (error) => queued.push(error),
        ),
        /Gemini 503/,
      ),
    );
    assert.equal(queued.length, 1);
    assert.match(String(queued[0]), /Gemini 503/);
  });

  it("finishes the step when the next one can't be queued", async () => {
    await quietly(() =>
      runStep(
        attempt(0),
        async () => {},
        async () => {
          throw new Error("database down");
        },
      ),
    );
  });
});

// The n of each job, sorted.
function sortedNs(jobs: { data: object }[]) {
  return jobs.map((job) => (job.data as { n: number }).n).sort();
}

// However many workers poll and however many jobs each takes at once, a user is scored, or has a resume parsed, once at
// a time: their next job waits until the running one is done, retries included, while other users' run.
describe("one job a user at a time", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  for (const real of [SCORE_MATCHES, PARSE_RESUME]) {
    it(`in ${real}`, async () => {
      const queue = `test-once-${randomUUID().slice(0, 8)}`;
      const [first, second] = [await newBoss(), await newBoss()];
      const { policy, retryLimit } = QUEUE_SETTINGS[real]!;
      await first.createQueue(queue, { policy, retryLimit, retryDelay: 0 });
      try {
        const running = await first.send(queue, { n: 1 }, { singletonKey: "user:a" });
        assert.deepEqual(sortedNs(await first.fetch(queue, { batchSize: 5 })), [1]);
        await first.send(queue, { n: 2 }, { singletonKey: "user:a" });
        await first.send(queue, { n: 3 }, { singletonKey: "user:b" });
        assert.deepEqual(sortedNs(await second.fetch(queue, { batchSize: 5 })), [3], "user a's second job waits");

        await first.fail(queue, running!, new Error("try again"));
        const next = await second.fetch(queue, { batchSize: 5 });
        assert.equal(next.length, 1, "the retry and the waiting job don't run together");
        assert.deepEqual(await first.fetch(queue, { batchSize: 5 }), []);
      } finally {
        await first.deleteQueue(queue);
        for (const boss of [first, second]) await boss.stop({ graceful: false });
      }
    });
  }
});

describe("queueForUser, parsing", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("runs only the user's newest upload next: one sent while another waits takes its place", async () => {
    const queue = `test-parse-newest-${randomUUID().slice(0, 8)}`;
    const boss = await newBoss();
    const { policy } = QUEUE_SETTINGS[PARSE_RESUME]!;
    await boss.createQueue(queue, { policy });
    try {
      await queueForUser(boss, queue, { userId: "u1", resumeId: "first" });
      await boss.fetch(queue);
      for (const resumeId of ["second", "third", "fourth"]) await queueForUser(boss, queue, { userId: "u1", resumeId });
      const { rows } = await boss
        .getDb()
        .executeSql("select data->>'resumeId' as resume from pgboss.job where name = $1 and state = 'created'", [queue]);
      assert.deepEqual(rows, [{ resume: "fourth" }]);
    } finally {
      await boss.deleteQueue(queue);
      await boss.stop({ graceful: false });
    }
  });
});
