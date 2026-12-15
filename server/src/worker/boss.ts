import { PgBoss, type ConstructorOptions, type JobWithMetadata } from "pg-boss";
import { countUnfinishedJobs } from "../../../database/queries/pgboss.js";
import { requireEnv } from "../../../database/env.js";
import { errorMessage } from "../env/errorMessage.js";
import { EMBED_JOBS, QUEUE_SETTINGS, SYNC_JOBS_QUEUES } from "./queues.js";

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
