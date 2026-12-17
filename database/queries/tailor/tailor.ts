import { type Database, databasePool } from "../../client.js";

export async function loadTailorJob(jobId: string, db: Database = databasePool()) {
  const { rows } = await db.query<{
    title: string;
    company_name: string | null;
    ad: string | null;
  }>(`select title, company_name, ad from jobs where id = $1`, [jobId]);
  return rows[0] ?? null;
}

export async function recordTailored(userId: string, jobId: string, ai: "claude" | "chatgpt", db: Database = databasePool()) {
  await db.query(
    `insert into tailored_jobs (user_id, job_id, ai) select p.id, j.id, $3 from profiles p, jobs j where p.id = $1 and j.id = $2
     on conflict (user_id, job_id) do update set ai = excluded.ai, at = now()`,
    [userId, jobId, ai],
  );
}
