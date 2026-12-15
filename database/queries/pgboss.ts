// pg-boss's own tables, through its database (boss.getDb()).
interface PgBossDatabase {
  executeSql: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
}

// Jobs in these queues not yet finished.
export async function countUnfinishedJobs(bossDatabase: PgBossDatabase, queues: string[]): Promise<number> {
  const { rows } = await bossDatabase.executeSql(
    `select count(*)::int as count from pgboss.job where name = any($1) and state in ('created', 'retry', 'active')`,
    [queues],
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
