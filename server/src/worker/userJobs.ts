import type { PgBoss } from "pg-boss";
import { countUnfinishedJobs, replaceQueuedData } from "../../../database/queries/pgboss.js";
import { SCORE_MATCHES } from "./queues.js";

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
