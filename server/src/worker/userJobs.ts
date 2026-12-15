import type { PgBoss } from "pg-boss";
import { replaceQueuedData } from "../../../database/queries/pgboss.js";

// Queues a user's parse run; one already waiting takes the new data instead.
export async function queueForUser<T extends { userId: string }>(boss: PgBoss, queue: string, data: T): Promise<void> {
  const singletonKey = `user:${data.userId}`;
  const id = await boss.send(queue, data, { singletonKey });
  if (id === null) await replaceQueuedData(boss.getDb(), queue, singletonKey, data);
}
