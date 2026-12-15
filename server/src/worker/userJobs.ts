import type { PgBoss } from "pg-boss";

// Queues for whatever queue u pass in
export async function queueForUser<T extends { userId: string }>(boss: PgBoss, queue: string, data: T): Promise<void> {
  await boss.send(queue, data, { singletonKey: `user:${data.userId}` });
}
