import { PgBoss, type ConstructorOptions, type JobWithMetadata } from "pg-boss";
import { requireEnv } from "../../env/server.js";
import { EMBED_JOBS, NOTIFY_POLLING_SECONDS, QUEUE_SETTINGS, SYNC_JOBS_QUEUES } from "./queues.js";

export async function startBoss(options: Omit<ConstructorOptions, "connectionString">): Promise<PgBoss> {
  const boss = new PgBoss({ connectionString: requireEnv("DATABASE_URL")[0], ...options });
  boss.on("error", () => {});
  await boss.start();
  for (const [name, { policy, ...queueOptions }] of Object.entries(QUEUE_SETTINGS)) {
    if (await boss.getQueue(name)) await boss.updateQueue(name, queueOptions);
    else await boss.createQueue(name, { policy, ...queueOptions });
  }
  return boss;
}

// Stops pg-boss gracefully on SIGINT or SIGTERM: before runs first, after once pg-boss has stopped.
export function stopOnSignals(boss: PgBoss, hooks: { before?: () => unknown; after?: () => unknown }): void {
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      await hooks.before?.();
      await boss.stop({ graceful: true }).catch(() => {
        process.exitCode = 1;
      });
      await hooks.after?.();
    });
}

// Runs up to concurrency of a notify queue's jobs at once, each worker looking for another job as soon as it finishes one.
// Left to pg-boss it would first wait for a notification or its slow poll, with jobs already waiting.
export async function workThrough<T extends object>(
  boss: PgBoss,
  queue: string,
  concurrency: number,
  run: (job: JobWithMetadata<T>) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < concurrency; i++) {
    const options = { includeMetadata: true, notifyPollingIntervalSeconds: NOTIFY_POLLING_SECONDS } as const;
    const workerId: string = await boss.work<T, void, typeof options>(queue, options, ([job]) => {
      boss.notifyWorker(workerId);
      return run(job!);
    });
  }
}

// Whether any job in these queues is waiting, due a retry or running (findJobs' queued leaves out the running ones).
export async function hasUnfinishedJobs(boss: PgBoss, queues: string[]): Promise<boolean> {
  const { rows } = await boss
    .getDb()
    .executeSql("select 1 from pgboss.job where name = any($1) and state in ('created', 'retry', 'active') limit 1", [queues]);
  return rows.length > 0;
}

// Settles a sync job, then queues embed-jobs if no sync job is left waiting or running.
export async function queueEmbeddingIfSyncsDone(boss: PgBoss, job: { name: string; id: string; retryCount: number }, error: unknown) {
  // this is primarily for the last attempt of the last job in the last queue where it will exit false instead of queing next because it wiwll count itself as not done, sop we always wait for it to finsih!
  const attempt = { id: job.id, retryCount: job.retryCount };
  if (error === null) await boss.complete(job.name, attempt);
  else await boss.fail(job.name, attempt, { message: (error as Error).message });

  if (await hasUnfinishedJobs(boss, Object.values(SYNC_JOBS_QUEUES))) return false;
  return queueNext(boss, EMBED_JOBS);
}

export async function queueNext(boss: PgBoss, queue: string): Promise<boolean> {
  const id = await boss.send(queue, {}, { singletonKey: queue });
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
    await run();
  } catch (err) {
    error = err;
    throw err;
  } finally {
    if (error === null || isLastAttempt(job))
      await queueFollowing(error).catch((err) => console.error(`Queueing the step after ${job.name} failed:`, err));
  }
}

export function isLastAttempt(job: JobWithMetadata<unknown>): boolean {
  return job.retryCount >= job.retryLimit;
}
