import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import pg from "pg";
import { PgBoss, type ConstructorOptions, type JobWithMetadata } from "pg-boss";
import { DATABASE_CONNECTIONS, useDatabaseForTests } from "../../../database/client.js";
import { settings } from "../../../env/server.js";
import { sendDigests } from "../../emails/digest.js";
import {
  API_BOSS_OPTIONS,
  PARSE_RESUME,
  PREPARE_MATCHES,
  QUEUE_SETTINGS,
  SCHEDULES,
  SCHEDULE_TIME_ZONE,
  SYNC_JOBS_QUEUES,
  EMBED_JOBS,
  NOTIFY_POLLING_SECONDS,
  SCHEDULED_POLLING_SECONDS,
  WORKER_BOSS_OPTIONS,
} from "../queues.js";
import { hasUnfinishedJobs, queueEmbeddingIfSyncsDone, runStep, workThrough } from "../boss.js";
import { startScheduledWork } from "../schedule.js";
import { queueForUser } from "../userJobs.js";

describe("Gemini steps' expiry", () => {
  it("outlasts a step's worst case, so pg-boss never starts it again while it's still running", () => {
    const geminiWorstMs = 4 * settings.geminiRequestTimeoutMs + (2_000 + 4_000 + 8_000) * 1.25;
    const extractionMs = 30_000;
    assert.ok(QUEUE_SETTINGS[PARSE_RESUME]!.expireInSeconds! * 1000 > geminiWorstMs + extractionMs);
  });
});

describe("the API's and the worker's database connections", () => {
  it("fit together in the 15 the session pooler lets in, with the worker's LISTEN", () => {
    assert.ok(2 * DATABASE_CONNECTIONS + API_BOSS_OPTIONS.max + WORKER_BOSS_OPTIONS.max + 1 <= 15);
  });
});

describe("finished jobs kept", () => {
  it("are two days of sync jobs", () => {
    for (const queue of Object.values(SYNC_JOBS_QUEUES)) assert.equal(QUEUE_SETTINGS[queue]!.deleteAfterSeconds, 2 * 24 * 60 * 60);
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
      const shown = timesShownPerDay(hour!, minute!, SCHEDULE_TIME_ZONE, Date.UTC(2027, 0, 1));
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
    busy = await hasUnfinishedJobs(bosses[0]!, [...syncQueues, EMBED_JOBS]);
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

  it("waits while another sync hasn't started, then while it's running, and queues embedding once it finishes", async (t) => {
    if (busy) return t.skip("the sync or embed queues hold jobs");
    await insertSyncs(bosses[0]!);
    await bosses[0]!.insert(sync, [{ data: { test: true }, singletonKey: `company:test-c-${randomUUID()}`, retryLimit: 0 }]);
    const finish = (job: { id: string; retryCount: number }) => queueEmbeddingIfSyncsDone(bosses[0]!, { ...job, name: sync }, null);
    const [first] = await bosses[0]!.fetch(sync);
    const [second] = await bosses[1]!.fetch(sync);
    const whileWaiting = await finish(first!);
    const [third] = await bosses[0]!.fetch(sync);
    const whileRunning = await finish(second!);
    const embedsWhileRunning = await jobCount(bosses[0]!, EMBED_JOBS);
    const afterLast = await finish(third!);
    await bosses[0]!.deleteAllJobs(EMBED_JOBS);
    assert.deepEqual([whileWaiting, whileRunning, afterLast], [false, false, true]);
    assert.equal(embedsWhileRunning, 0);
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

describe("a user's job whose worker died", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("is retried once it has been silent for a minute, not when it expires", async () => {
    const boss = await newBoss();
    const queue = `test-dead-${randomUUID().slice(0, 8)}`;
    try {
      for (const name of [PARSE_RESUME, PREPARE_MATCHES]) assert.equal(QUEUE_SETTINGS[name]!.heartbeatSeconds, 60);
      await boss.createQueue(queue, QUEUE_SETTINGS[PREPARE_MATCHES]!);
      const id = await boss.send(queue, {});
      await boss.fetch(queue);
      await boss.getDb().executeSql("update pgboss.job set heartbeat_on = now() - interval '61 seconds' where id = $1", [id]);
      await boss.supervise(queue);
      const { rows } = await boss.getDb().executeSql("select state from pgboss.job where id = $1", [id]);
      assert.deepEqual(rows, [{ state: "retry" }]);
    } finally {
      await boss.deleteQueue(queue).catch(() => {});
      await boss.stop({ graceful: false });
    }
  });
});

describe("prepare-matches", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("is still retried after an hour of failures, at most two minutes apart", async () => {
    const boss = await newBoss();
    const queue = `test-outage-${randomUUID().slice(0, 8)}`;
    try {
      await boss.createQueue(queue, QUEUE_SETTINGS[PREPARE_MATCHES]!);
      const id = await boss.send(queue, {});
      await boss.getDb().executeSql("update pgboss.job set retry_count = 30 where id = $1", [id]);
      await boss.fetch(queue);
      await boss.fail(queue, id!);
      const { rows } = await boss
        .getDb()
        .executeSql("select state, start_after <= now() + interval '121 seconds' as soon from pgboss.job where id = $1", [id]);
      assert.deepEqual(rows, [{ state: "retry", soon: true }]);
    } finally {
      await boss.deleteQueue(queue).catch(() => {});
      await boss.stop({ graceful: false });
    }
  });
});

describe("workThrough", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("runs every waiting job without a pause when more wait than it runs at once, and a user's second job after their first", async () => {
    const boss = await newBoss(WORKER_BOSS_OPTIONS);
    const queue = `test-through-${randomUUID().slice(0, 8)}`;
    try {
      await boss.createQueue(queue, QUEUE_SETTINGS[PREPARE_MATCHES]!);
      for (const user of ["a", "b", "c", "d", "e"]) await queueForUser(boss, queue, user);
      const ran: string[] = [];
      const started = Date.now();
      await workThrough<{ userId: string }>(boss, queue, 2, async ({ data }) => {
        ran.push(data.userId);
        if (data.userId === "a" && ran.filter((user) => user === "a").length === 1) await queueForUser(boss, queue, "a");
      });
      while (ran.length < 6 && Date.now() - started < 10_000) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(ran.toSorted(), ["a", "a", "b", "c", "d", "e"]);
    } finally {
      await boss.deleteQueue(queue).catch(() => {});
      await boss.stop({ graceful: false });
    }
  });
});

describe("scheduled queues", () => {
  it("all look for work once a minute, not every 2 seconds", async () => {
    const polls = new Map<string, number | undefined>();
    const fake = {
      schedule: async () => {},
      notifyWorker: () => {},
      work: async (queue: string, options: { pollingIntervalSeconds?: number }) => {
        polls.set(queue, options.pollingIntervalSeconds);
        return queue;
      },
    };
    await startScheduledWork(fake as unknown as PgBoss);
    const scheduled = Object.keys(QUEUE_SETTINGS).filter((queue) => queue !== PARSE_RESUME && queue !== PREPARE_MATCHES);
    assert.deepEqual([...polls.keys()].toSorted(), scheduled.toSorted());
    for (const [queue, seconds] of polls) assert.equal(seconds, 60, queue);
  });
});

describe("a sync queue's waiting companies", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("run one after another without waiting for the next poll, even after one fails", async () => {
    const boss = await newBoss(WORKER_BOSS_OPTIONS);
    const queue = `test-sync-${randomUUID().slice(0, 8)}`;
    try {
      await boss.createQueue(queue, QUEUE_SETTINGS[SYNC_JOBS_QUEUES.workday]!);
      await boss.insert(
        queue,
        [1, 2, 3, 4, 5].map((n) => ({ data: { n }, singletonKey: `company:${n}` })),
      );
      const ran: number[] = [];
      const started = Date.now();
      await workThrough<{ n: number }>(
        boss,
        queue,
        2,
        async ({ data }) => {
          ran.push(data.n);
          if (data.n === 2) throw new Error("board down");
        },
        { pollingIntervalSeconds: SCHEDULED_POLLING_SECONDS },
      );
      while (ran.length < 5 && Date.now() - started < 10_000) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(ran.toSorted(), [1, 2, 3, 4, 5]);
    } finally {
      await boss.deleteQueue(queue).catch(() => {});
      await boss.stop({ graceful: false });
    }
  });
});

describe("queueForUser", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const queue = `test-parse-${randomUUID().slice(0, 8)}`;
  let boss: PgBoss;

  before(async () => {
    boss = await newBoss();
    await boss.createQueue(queue, { policy: "stately" });
  });

  after(async () => {
    await boss.deleteQueue(queue);
    await boss.stop({ graceful: false });
  });

  it("starts a job straight away, and keeps one waiting job when the user uploads again", async () => {
    await queueForUser(boss, queue, "u4");
    await queueForUser(boss, queue, "u4");
    const { rows } = await boss
      .getDb()
      .executeSql("select start_after <= now() as now from pgboss.job where name = $1 and data->>'userId' = 'u4'", [queue]);
    assert.deepEqual(rows, [{ now: true }]);
  });
});

function attempt(retryCount: number) {
  return { name: "embed-jobs", retryCount, retryLimit: 1 } as JobWithMetadata<unknown>;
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
    await assert.rejects(
      runStep(
        attempt(0),
        async () => {
          throw new Error("Gemini 503");
        },
        async (error) => queued.push(error),
      ),
      /Gemini 503/,
    );
    assert.deepEqual(queued, []);
  });

  it("queues the next step with the error when the last attempt fails, and still rethrows it", async () => {
    const queued: unknown[] = [];
    await assert.rejects(
      runStep(
        attempt(1),
        async () => {
          throw new Error("Gemini 503");
        },
        async (error) => queued.push(error),
      ),
      /Gemini 503/,
    );
    assert.equal(queued.length, 1);
    assert.match(String(queued[0]), /Gemini 503/);
  });

  it("finishes the step when the next one can't be queued", async () => {
    await runStep(
      attempt(0),
      async () => {},
      async () => {
        throw new Error("database down");
      },
    );
  });
});

// The n of each job, sorted.
function sortedNs(jobs: { data: object }[]) {
  return jobs.map((job) => (job.data as { n: number }).n).sort();
}

// However many workers poll and however many jobs each takes at once, a user has a resume parsed once at a time: their next job waits until the running one is done, retries included, while other users' run.
describe("one job a user at a time", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  for (const real of [PARSE_RESUME]) {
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

describe("prepare-matches", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  it("retries a failed preparation 60 times, about two hours, then says the user's newest job failed", async () => {
    const queue = `test-prepare-${randomUUID().slice(0, 8)}`;
    const boss = await newBoss();
    await boss.createQueue(queue, { ...QUEUE_SETTINGS[PREPARE_MATCHES]!, retryDelay: 0, retryDelayMax: 0 });
    try {
      await queueForUser(boss, queue, "u1");
      const newest = async (userId: string) => (await boss.findJobs(queue, { key: `user:${userId}` })).at(-1);
      assert.equal((await newest("u1"))?.state, "created");
      for (const state of [...Array<string>(60).fill("retry"), "failed"]) {
        const [job] = await boss.fetch(queue);
        await boss.fail(queue, job!.id, { message: "embedding their profile failed" });
        assert.deepEqual(await newest("u1").then((job) => [job?.state, job?.data]), [state, { userId: "u1" }]);
      }
      assert.equal(await newest("u2"), undefined);
    } finally {
      await boss.deleteQueue(queue);
      await boss.stop({ graceful: false });
    }
  });
});

describe("sendDigests", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const realFetch = globalThis.fetch;
  let sent: { to: string; subject: string; html: string; key: string }[];
  let failFor: string | null;

  async function newUser(emailAt: string, jobTitles: string[]): Promise<{ id: string; email: string }> {
    const id = randomUUID();
    const email = `${id}@example.test`;
    await client.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
    await client.query("insert into public.profiles (id) values ($1)", [id]);
    await client.query(
      `insert into pg_temp.profiles (id, contact, wanted_roles, email_at)
       values ($1, '{"name": "Ana <b> Lee"}', '{}', ${emailAt})`,
      [id],
    );
    const company = await client.query(
      "insert into companies (name, job_board, company_board_id) values ('Acme', 'lever', $1) returning id",
      [`test-${id}`],
    );
    for (const [i, title] of jobTitles.entries()) {
      const job = await client.query(
        `insert into jobs (company_id, company_name, board_job_id, title, city, state, apply_url)
         values ($1, 'Smith & Co', $2, $3, 'Sydney', 'New South Wales', 'https://example.com/?a=1&b=2') returning id`,
        [company.rows[0].id, String(i), title],
      );
      await client.query("insert into job_matches (user_id, job_id, match_score) values ($1, $2, $3)", [id, job.rows[0].id, 90 - i]);
    }
    return { id, email };
  }

  const emailedNow = async () =>
    (await client.query("select id from pg_temp.profiles where email_at = now() order by id")).rows.map((row) => row.id);

  before(() => client.connect());
  beforeEach(async () => {
    sent = [];
    failFor = null;
    settings.resendApiKey = "test";
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(String(url), "https://api.resend.com/emails");
      const email = JSON.parse(String(init!.body));
      if (email.to === failFor) return new Response("{}", { status: 500 });
      sent.push({ ...email, key: new Headers(init!.headers).get("Idempotency-Key") });
      return Response.json({ id: "1" });
    }) as typeof fetch;
    await client.query("begin");
    await client.query("create temp table profiles (like public.profiles including defaults) on commit drop");
    useDatabaseForTests(client);
  });
  afterEach(async () => {
    useDatabaseForTests(null);
    globalThis.fetch = realFetch;
    settings.resendApiKey = null;
    await client.query("rollback");
  });
  after(() => client.end());

  it("emails the users last emailed more than 4 days ago, oldest first, with their top 5 new jobs", async () => {
    const notDue = await newUser("now() - interval '4 days'", ["Nurse"]);
    const justDue = await newUser("now() - interval '4 days 1 minute'", ["Nurse"]);
    const longDue = await newUser("now() - interval '30 days'", ["<i>Chef</i>", "Two", "Three", "Four", "Five", "Six"]);
    const today = new Date().toISOString().slice(0, 10);
    await sendDigests();
    assert.deepEqual(
      sent.map(({ to, subject, key }) => ({ to, subject, key })),
      [
        { to: longDue.email, subject: "🎯 Could be your offer", key: `digest-${longDue.id}-${today}` },
        { to: justDue.email, subject: "🎯 Could be your offer", key: `digest-${justDue.id}-${today}` },
      ],
    );
    const { html } = sent[0]!;
    for (const text of [
      "90% match. 1 job out of 6, and it's in Sydney NSW.",
      "Hey Ana, we scored <b>6 new jobs</b>",
      "Your top match of 6<",
      '<td width="90%"',
      "&lt;i&gt;Chef&lt;/i&gt;",
      "Smith &amp; Co &middot; Sydney NSW &middot; Posted today",
      "https://example.com/?a=1&amp;b=2",
      "4 more strong matches",
      '<td width="86%"',
      "See the other one ranked for you",
      "mailto:karthik@applyahead.com.au?subject=Unsubscribe",
      "Go get it.",
    ])
      assert.ok(html.includes(text), text);
    assert.ok(!html.includes("<i>") && !html.includes("Six"));
    const only = sent[1]!.html;
    assert.ok(only.includes("we scored <b>1 new job</b>") && only.includes("Your top match<"));
    assert.ok(!only.includes("more strong") && !only.includes("See the other"));
    assert.deepEqual(await emailedNow(), [justDue.id, longDue.id].sort());
    assert.ok(!sent.some(({ to }) => to === notDue.email));
  });

  it("includes every job posted from the Sydney day of the user's last email, and drops the praise when the top score is below 80", async () => {
    const user = await newUser("now() - interval '7 days'", ["Since", "Before"]);
    const emailDay = "((now() - interval '7 days') at time zone 'Australia/Sydney')::date";
    const update = (daysBefore: number, title: string) =>
      client.query(
        `update jobs set posted_at = (${emailDay} - ${daysBefore}) at time zone 'UTC' where title = $2 and id in (select job_id from job_matches where user_id = $1)`,
        [user.id, title],
      );
    await update(0, "Since");
    await update(1, "Before");
    await client.query("update job_matches set match_score = 79 where user_id = $1", [user.id]);
    await sendDigests();
    assert.equal(sent.length, 1);
    const { html } = sent[0]!;
    assert.ok(html.includes("Since") && html.includes("Posted 7 days ago") && html.includes("79% match. 1 new job"));
    assert.ok(!html.includes("Before") && !html.includes("Go get it."));
  });

  it("sends nothing to a user without new open, unapplied jobs, but still sets their email_at", async () => {
    const user = await newUser("now() - interval '6 days'", ["Old", "Closed", "Applied"]);
    const update = (set: string, title: string) =>
      client.query(`update jobs set ${set} where title = $2 and id in (select job_id from job_matches where user_id = $1)`, [
        user.id,
        title,
      ]);
    await update("posted_at = now() - interval '10 days'", "Old");
    await update("apply_url = ''", "Closed");
    await client.query(
      "update job_matches set applied_at = now() where user_id = $1 and job_id in (select id from jobs where title = 'Applied')",
      [user.id],
    );
    await sendDigests();
    assert.deepEqual(sent, []);
    assert.deepEqual(await emailedNow(), [user.id]);
  });

  it("carries on after one user fails, leaving that user's email_at as it was", async () => {
    const failing = await newUser("now() - interval '7 days'", ["Nurse"]);
    const next = await newUser("now() - interval '6 days'", ["Nurse"]);
    failFor = failing.email;
    await sendDigests();
    assert.deepEqual(
      sent.map(({ to }) => to),
      [next.email],
    );
    assert.deepEqual(await emailedNow(), [next.id]);
  });
});
