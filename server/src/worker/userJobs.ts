import type { PgBoss } from "pg-boss";

// Queues for whatever queue u pass in
export async function queueForUser(boss: PgBoss, queue: string, userId: string): Promise<void> {
  await boss.send(queue, { userId }, { singletonKey: `user:${userId}` });
}
