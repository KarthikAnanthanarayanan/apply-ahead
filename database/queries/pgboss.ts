// pg-boss's own tables, through its database (boss.getDb()).
interface PgBossDatabase {
  executeSql: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
}

// Jobs in these queues not yet finished: every one, or only the user's.
export async function countUnfinishedJobs(bossDatabase: PgBossDatabase, queues: string[], userId: string | null = null): Promise<number> {
  const { rows } = await bossDatabase.executeSql(
    `select count(*)::int as count from pgboss.job
     where name = any($1) and state in ('created', 'retry', 'active') and ($2::text is null or data->>'userId' = $2)`,
    [queues, userId],
  );
  return (rows[0] as { count: number }).count;
}

// The user's job waiting in a queue (not yet started) takes the newest job's data instead, so the newest is the one run.
export async function replaceQueuedData(
  bossDatabase: PgBossDatabase,
  queue: string,
  singletonKey: string,
  newestData: object,
): Promise<void> {
  await bossDatabase.executeSql(`update pgboss.job set data = $3 where name = $1 and singleton_key = $2 and state = 'created'`, [
    queue,
    singletonKey,
    JSON.stringify(newestData),
  ]);
}

// Whether the user's newest job in the queue failed its last attempt. False when they have none (pg-boss deletes
// finished jobs after a week).
export async function newestUserJobFailed(bossDatabase: PgBossDatabase, queue: string, userId: string): Promise<boolean> {
  const { rows } = await bossDatabase.executeSql(
    `select state from pgboss.job where name = $1 and data->>'userId' = $2 order by created_on desc limit 1`,
    [queue, userId],
  );
  return (rows[0] as { state: string } | undefined)?.state === "failed";
}
