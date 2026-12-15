import { PgBoss, type ConstructorOptions, type JobWithMetadata, type Queue } from "pg-boss";
import type { JobBoard } from "../jobBoards/clients/common/types.js";
import { countUnfinishedJobs, replaceQueuedData } from "../../../database/queries/pgboss.js";
import { errorMessage } from "../env/errorMessage.js";
import { requireEnv } from "../../../database/env.js";
import { settings } from "../env/settings.js";

// Nightly: dispatch-job-syncs (3am) -> sync-{board}-jobs -> embed-jobs -> cleanse-data, each queued by the one before.
export const DISPATCH_JOB_SYNCS = "dispatch-job-syncs";
export const EMBED_JOBS = "embed-jobs";
export const CLEANSE_DATA = "cleanse-data";
export const SCORE_MATCHES = "score-matches";
export const PARSE_RESUME = "parse-resume";
export const RECALIBRATE_MATCHING = "recalibrate-matching";
export const DISCOVER_COMPANIES = "discover-companies";

export const SCHEDULE_TIME_ZONE = "Australia/Sydney";
// Not 2am: daylight saving skips it one night a year.
export const SCHEDULES: Record<string, string> = {
  [RECALIBRATE_MATCHING]: "0 1 * * *",
  [DISPATCH_JOB_SYNCS]: "0 3 * * *",
  [DISCOVER_COMPANIES]: "0 10 * * 6",
};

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

const HOUR = 60 * 60;

// A nightly step: one at a time, retried once.
function step(expireInSeconds: number, retryDelay = 15 * 60): Omit<Queue, "name"> {
  return { policy: "exclusive", retryLimit: 1, retryDelay, expireInSeconds };
}

export const QUEUE_SETTINGS: Record<string, Omit<Queue, "name">> = {
  [DISPATCH_JOB_SYNCS]: step(15 * 60),
  ...Object.fromEntries(
    Object.values(SYNC_JOBS_QUEUES).map((queue) => [
      queue,
      {
        ...step(settings.syncJobExpireMinutes * 60, settings.syncJobRetryDelayMinutes * 60),
        policy: "singleton",
        deleteAfterSeconds: settings.syncJobsKeptDays * 24 * HOUR,
      },
    ]),
  ),
  [EMBED_JOBS]: step(2 * HOUR),
  [CLEANSE_DATA]: step(30 * 60),
  [RECALIBRATE_MATCHING]: step(HOUR),
  [DISCOVER_COMPANIES]: step(12 * HOUR, HOUR),
  // A user is waiting: one job a user at a time (stately), and a new one wakes the worker at once (notify).
  [SCORE_MATCHES]: { policy: "stately", retryLimit: 1, retryDelay: 5, expireInSeconds: 15 * 60, notify: true },
  [PARSE_RESUME]: { policy: "stately", retryLimit: 2, retryDelay: 20, expireInSeconds: 15 * 60, notify: true },
};

// Small pools: Supabase's session pooler lets 15 clients in across every process.
export const WORKER_BOSS_OPTIONS = { useListenNotify: true, max: 3 } as const;
export const API_BOSS_OPTIONS = { max: 2, supervise: false, schedule: false } as const;
export const NOTIFY_POLLING_SECONDS = 30;

export async function startBoss(options: Omit<ConstructorOptions, "connectionString">): Promise<PgBoss> {
  const boss = new PgBoss({ connectionString: requireEnv("DATABASE_URL")[0], ...options });
  boss.on("error", (err) => console.error("pg-boss error:", err));
  await boss.start();
  for (const [name, { policy, ...queueOptions }] of Object.entries(QUEUE_SETTINGS)) {
    if (await boss.getQueue(name)) await boss.updateQueue(name, queueOptions);
    else await boss.createQueue(name, { policy, ...queueOptions });
  }
  return boss;
}

// Queues a user's parse or scoring run; one already waiting takes the new data instead.
export async function queueForUser<T extends { userId: string }>(boss: PgBoss, queue: string, data: T): Promise<void> {
  const id = await boss.send(queue, data, { singletonKey: userKey(data.userId) });
  if (id === null) await replaceQueuedData(boss.getDb(), queue, userKey(data.userId), data);
}

// Whether the user is being scored, first queueing an incremental run when their matches are stale.
export async function scoreIfStale(boss: PgBoss, userId: string, areMatchesStale: (userId: string) => Promise<boolean>): Promise<boolean> {
  if (await isScoring(boss, userId)) return true;
  if (!(await areMatchesStale(userId))) return false;
  await boss.send(SCORE_MATCHES, { userId, incremental: true }, { singletonKey: userKey(userId) });
  return true;
}

function userKey(userId: string): string {
  return `user:${userId}`;
}

export async function isScoring(boss: PgBoss, userId: string): Promise<boolean> {
  return (await countUnfinishedJobs(boss.getDb(), [SCORE_MATCHES], userId)) > 0;
}

// Settles a sync job, then queues embed-jobs if no sync job is left. Settling first means the last of two syncs
// finishing together on different workers sees the other settled.
export async function queueEmbeddingIfSyncsDone(boss: PgBoss, job: { name: string; id: string; retryCount: number }, error: unknown) {
  const attempt = { id: job.id, retryCount: job.retryCount };
  if (error === null) await boss.complete(job.name, attempt);
  else await boss.fail(job.name, attempt, { message: errorMessage(error) });
  if ((await countUnfinishedJobs(boss.getDb(), Object.values(SYNC_JOBS_QUEUES))) > 0) return false;
  return queueNext(boss, EMBED_JOBS);
}

export async function queueNext(boss: PgBoss, queue: string): Promise<boolean> {
  const id = await boss.send(queue, {}, { singletonKey: queue });
  console.log(id ? `Queued ${queue}` : `${queue} is already queued or running`);
  return id !== null;
}

// Runs a nightly step, then queues the next one unless the step failed and will be retried.
export async function runStep(
  job: JobWithMetadata<unknown>,
  run: () => Promise<void>,
  queueFollowing: (error: unknown) => Promise<unknown>,
): Promise<void> {
  let error: unknown = null;
  try {
    await logFailure(job.name, run);
  } catch (err) {
    error = err;
    throw err;
  } finally {
    if (error === null || isLastAttempt(job))
      await queueFollowing(error).catch((err) => console.error(`${job.name}: could not queue the next step:`, err));
  }
}

export function isLastAttempt(job: JobWithMetadata<unknown>): boolean {
  return job.retryCount >= job.retryLimit;
}

export async function logFailure(name: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(`${name} failed:`, err);
    throw err;
  }
}

// Stops pg-boss gracefully on SIGINT or SIGTERM: before runs first, after once pg-boss has stopped.
export function stopOnSignals(boss: PgBoss, what: string, hooks: { before?: () => unknown; after?: () => unknown }): void {
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      console.log(`${signal} received, stopping ${what}`);
      await hooks.before?.();
      await boss.stop({ graceful: true }).catch((err) => {
        console.error("pg-boss did not stop cleanly:", err);
        process.exitCode = 1;
      });
      await hooks.after?.();
    });
}
