import { PgBoss, type ConstructorOptions, type JobWithMetadata, type Queue } from "pg-boss";
import type { JobBoard } from "../jobBoards/clients/common/types.js";
import { countUnfinishedJobs, replaceQueuedData } from "../../../database/queries/pgboss.js";
import { errorMessage } from "../env/errorMessage.js";
import { requireEnv } from "../../../database/env.js";
import { settings } from "../env/settings.js";

// The nightly chain, each step queued when the one before it finishes:
//   dispatch-job-syncs (3am) -> sync-{board}-jobs -> embed-jobs -> cleanse-data
// Besides it: score-matches when a user confirms their profile or opens the app with stale matches, parse-resume on
// upload, recalibrate-matching nightly and discover-companies weekly.

export const DISPATCH_JOB_SYNCS = "dispatch-job-syncs";
// Embeds the contents, summaries and titles of jobs ingest saved without an embedding (nightly, Batch API).
export const EMBED_JOBS = "embed-jobs";
export const CLEANSE_DATA = "cleanse-data";
export const SCORE_MATCHES = "score-matches";
export const PARSE_RESUME = "parse-resume";
// Retrains the match model from what users did (matching/training/retrainFromUsers.ts) and saves a new version when it makes no
// more mistakes than the one in use.
export const RECALIBRATE_MATCHING = "recalibrate-matching";
// Finds new company boards in Common Crawl's newest snapshot and saves those with an Australian job.
export const DISCOVER_COMPANIES = "discover-companies";

export const SCHEDULE_TIME_ZONE = "Australia/Sydney";
// Each a local time that happens exactly once every day. 2am doesn't: the clocks skip it on the first Sunday of October,
// and pg-boss sends nothing for a time that never comes.
export const SCHEDULES: Record<string, string> = {
  [RECALIBRATE_MATCHING]: "0 1 * * *", // 1am: before the job sync, so the night's scoring uses it
  [DISPATCH_JOB_SYNCS]: "0 3 * * *",
  [DISCOVER_COMPANIES]: "0 10 * * 6", // Saturday 10am
};

// Board-specific Queues: one per job board, each fetches and saves its companies' jobs.
export const SYNC_JOBS_QUEUES: Record<JobBoard, string> = {
  greenhouse: "sync-greenhouse-jobs",
  lever: "sync-lever-jobs",
  ashby: "sync-ashby-jobs",
  workday: "sync-workday-jobs",
  workable: "sync-workable-jobs",
  teamtailor: "sync-teamtailor-jobs",
  bamboohr: "sync-bamboohr-jobs",
  smartrecruiters: "sync-smartrecruiters-jobs",
  rippling: "sync-rippling-jobs",
  jobadder: "sync-jobadder-jobs",
  oracle: "sync-oracle-jobs",
  prosple: "sync-prosple-jobs",
};

const HOUR_SECONDS = 60 * 60;
type QueueSettings = Pick<Queue, "policy" | "retryLimit" | "retryDelay" | "expireInSeconds" | "deleteAfterSeconds" | "notify">;
// A scheduled or chained step: one at a time, tried once more after retryDelay.
const stepSettings = (expireInSeconds: number, retryDelay = 15 * 60): QueueSettings => ({
  policy: "exclusive",
  retryLimit: 1,
  retryDelay,
  expireInSeconds,
});

export const QUEUE_SETTINGS: Record<string, QueueSettings> = {
  [DISPATCH_JOB_SYNCS]: stepSettings(15 * 60),
  // One job per company a night, read by nothing once it's done: SYNC_JOBS_KEPT_DAYS nights' are kept, not pg-boss's seven.
  ...Object.fromEntries(
    Object.values(SYNC_JOBS_QUEUES).map((queue) => [
      queue,
      {
        ...stepSettings(settings.syncJobExpireMinutes * 60, settings.syncJobRetryDelayMinutes * 60),
        policy: "singleton",
        deleteAfterSeconds: settings.syncJobsKeptDays * 24 * HOUR_SECONDS,
      },
    ]),
  ),
  [EMBED_JOBS]: stepSettings(2 * HOUR_SECONDS),
  [CLEANSE_DATA]: stepSettings(30 * 60),
  [RECALIBRATE_MATCHING]: stepSettings(HOUR_SECONDS),
  [DISCOVER_COMPANIES]: stepSettings(12 * HOUR_SECONDS, HOUR_SECONDS),
  // A user may be watching a run (GET /jobs/stream) or waiting on a parse: a new one wakes an idle worker at once
  // (LISTEN/NOTIFY, see WORKER_BOSS_OPTIONS), and a failed one is tried again soon.
  [SCORE_MATCHES]: { policy: "stately", retryLimit: 1, retryDelay: 5, expireInSeconds: 15 * 60, notify: true },
  [PARSE_RESUME]: { policy: "stately", retryLimit: 2, retryDelay: 20, expireInSeconds: 15 * 60, notify: true },
};

// Production's DATABASE_URL is Supabase's session pooler, which keeps LISTEN (the transaction pooler wouldn't) and lets
// 15 clients in at once across every process. The worker and the API stay 2 below it, so a migration applied by hand
// still gets in; at pg-boss's default pool of 10 a busy worker didn't.

// The worker's pg-boss: it holds one LISTEN connection besides its pool, so a queue with notify wakes its idle workers
// at once; they still poll, every NOTIFY_POLLING_SECONDS, in case a notification is lost. Its pool only fetches and
// completes jobs, so it stays small and leaves the session pooler's room to scoring (DATABASE_CONNECTIONS).
export const WORKER_BOSS_OPTIONS = { useListenNotify: true, max: 3 } as const;
// The API's pg-boss only sends jobs and reads their state: a small pool, no maintenance or scheduling.
export const API_BOSS_OPTIONS = { max: 2, supervise: false, schedule: false } as const;
export const NOTIFY_POLLING_SECONDS = 30;

export async function startBoss(options: Omit<ConstructorOptions, "connectionString">): Promise<PgBoss> {
  const boss = new PgBoss({ connectionString: requireEnv("DATABASE_URL")[0], ...options });
  boss.on("error", (err) => console.error("pg-boss error:", err));
  await boss.start();

  for (const [name, { policy, ...options }] of Object.entries(QUEUE_SETTINGS)) {
    const existing = await boss.getQueue(name);
    if (!existing) {
      await boss.createQueue(name, { policy, ...options });
      continue;
    }
    // pg-boss can't change a queue's policy in place, and deleting the queue would drop its jobs.
    if (existing.policy !== policy) {
      await boss.stop({ graceful: false });
      throw new Error(
        `Queue "${name}" has policy "${existing.policy}" but QUEUE_SETTINGS says "${policy}". ` +
          `Delete the queue (boss.deleteQueue("${name}")) once it has no jobs you need, then start again.`,
      );
    }
    // A queue made when queues had heartbeats keeps its heartbeat until it's cleared: null clears it.
    const clearHeartbeat = existing.heartbeatSeconds ? ({ heartbeatSeconds: null } as unknown as Pick<Queue, "heartbeatSeconds">) : {};
    await boss.updateQueue(name, { ...options, ...clearHeartbeat });
  }

  return boss;
}

// Queues a user's resume parse, or a full scoring run after a profile change. Their jobs run one at a time with at most
// one more waiting (stately, keyed by user), which takes the newest data: the newest upload, or a full run in place of
// a waiting incremental one (below).
export async function queueForUser<T extends { userId: string }>(boss: PgBoss, queue: string, data: T): Promise<void> {
  const id = await boss.send(queue, data, { singletonKey: userKey(data.userId) });
  if (id === null) await replaceQueuedData(boss.getDb(), queue, userKey(data.userId), data);
}

// Whether the user has a scoring run queued or going, queueing an incremental one first when their matches are stale
// (areMatchesStale). Their matches already saved are shown meanwhile. However many tabs or reloads ask at once, the
// queue keeps one waiting run a user (stately, keyed by user).
export async function scoreIfStale(
  boss: Pick<PgBoss, "getDb" | "send">,
  userId: string,
  areMatchesStale: (userId: string) => Promise<boolean>,
  queue = SCORE_MATCHES,
): Promise<boolean> {
  if (await isScoring(boss, userId, queue)) return true;
  if (!(await areMatchesStale(userId))) return false;
  await boss.send(queue, { userId, incremental: true }, { singletonKey: userKey(userId) });
  return true;
}

// Scoring and parsing run one job a user at a time (stately): this keys them.
const userKey = (userId: string) => `user:${userId}`;

export async function isScoring(boss: Pick<PgBoss, "getDb">, userId: string, queue = SCORE_MATCHES): Promise<boolean> {
  return (await countUnfinishedJobs(boss.getDb(), [queue], userId)) > 0;
}

// Settles a sync job that has run its last attempt, then queues embed-jobs once no sync job is left unfinished. The job
// settles before counting so this works across workers: when the last two syncs finish together, whichever settles
// second sees the other settled. (Left to pg-boss, both would still be active when counted, and neither would queue it.)
export async function queueEmbeddingIfSyncsDone(
  boss: PgBoss,
  job: { name: string; id: string; retryCount: number },
  error: unknown,
  syncQueues: string[] = Object.values(SYNC_JOBS_QUEUES),
  embedQueue = EMBED_JOBS,
): Promise<boolean> {
  // The attempt, so a worker whose claim lapsed can't settle a newer attempt of the job.
  const attempt = { id: job.id, retryCount: job.retryCount };
  if (error === null) await boss.complete(job.name, attempt);
  else await boss.fail(job.name, attempt, { message: errorMessage(error) });
  if ((await countUnfinishedJobs(boss.getDb(), syncQueues)) > 0) return false;
  return queueNext(boss, embedQueue);
}

// Queues a step of the nightly chain unless it is already queued or running. Returns whether it was queued.
export async function queueNext(boss: PgBoss, queue: string): Promise<boolean> {
  const id = await boss.send(queue, {}, { singletonKey: queue });
  console.log(id ? `Queued ${queue}` : `${queue} is already queued or running`);
  return id !== null;
}

// Runs a nightly step, then queues the one after it, unless the step failed and will be retried. queueFollowing gets
// the step's error, or null when it succeeded.
export async function runStep(
  job: JobWithMetadata<unknown>,
  step: () => Promise<void>,
  queueFollowing: (error: unknown) => Promise<unknown>,
): Promise<void> {
  let error: unknown = null;
  try {
    await logFailure(job.name, step);
  } catch (err) {
    error = err;
    throw err;
  } finally {
    if (error === null || isLastAttempt(job)) {
      try {
        await queueFollowing(error);
      } catch (err) {
        console.error(`${job.name}: could not queue the next step:`, err);
      }
    }
  }
}

export function isLastAttempt(job: JobWithMetadata<unknown>): boolean {
  return job.retryCount >= job.retryLimit;
}

// Logs a failed job under its queue's name, then rethrows it so pg-boss retries it.
export async function logFailure(name: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(`${name} failed:`, err);
    throw err;
  }
}

let stopping = false;

// Stops pg-boss gracefully, once, on SIGINT or SIGTERM: before runs first, after once pg-boss has stopped.
export function stopOnSignals(boss: PgBoss, processName: string, hooks: { before?: () => unknown; after?: () => unknown }): void {
  for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, (signal) => void shutdown(boss, processName, hooks, signal));
}

async function shutdown(boss: PgBoss, what: string, hooks: { before?: () => unknown; after?: () => unknown }, signal: NodeJS.Signals) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, stopping ${what}`);
  await hooks.before?.();
  try {
    await boss.stop({ graceful: true });
  } catch (err) {
    console.error("pg-boss did not stop cleanly:", err);
    process.exitCode = 1;
  }
  await hooks.after?.();
}
