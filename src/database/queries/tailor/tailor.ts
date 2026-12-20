import { databasePool } from "../../client.js";

export async function loadTailorJob(jobId: string): Promise<{ title: string; company_name: string | null; ad: string | null } | null> {
  const { rows } = await databasePool().query<{ title: string; company_name: string | null; ad: string | null }>(
    `select title, company_name, ad from jobs where id = $1`,
    [jobId],
  );
  return rows[0] ?? null;
}

export async function recordTailored(userId: string, jobId: string, ai: "claude" | "chatgpt"): Promise<void> {
  await databasePool().query(
    `insert into tailored_jobs (user_id, job_id, ai) select p.id, j.id, $3 from profiles p, jobs j where p.id = $1 and j.id = $2
     for key share of j
     on conflict (user_id, job_id) do update set ai = excluded.ai, at = now()`,
    [userId, jobId, ai],
  );
}

export async function clearTailored(userId: string, jobId: string): Promise<void> {
  await databasePool().query(`delete from tailored_jobs where user_id = $1 and job_id = $2`, [userId, jobId]);
}
