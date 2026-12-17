import { type Database, databasePool } from "../../client.js";

// The job the user is tailoring their resume for, or null when it doesn't exist: a closed job is deleted at its next sync.
export async function loadTailorJob(jobId: string, db: Database = databasePool()) {
  const { rows } = await db.query<{
    title: string;
    company_name: string | null;
    ad: string | null;
  }>(`select title, company_name, ad from jobs where id = $1`, [jobId]);
  return rows[0] ?? null;
}

// Records the AI the user opened the job's Tailor prompt in, replacing the one before. Nothing once the job has closed.
export async function recordTailored(userId: string, jobId: string, ai: "claude" | "chatgpt", db: Database = databasePool()) {
  await db.query(
    `insert into tailored_jobs (user_id, job_id, ai) select p.id, j.id, $3 from profiles p, jobs j where p.id = $1 and j.id = $2
     on conflict (user_id, job_id) do update set ai = excluded.ai, at = now()`,
    [userId, jobId, ai],
  );
}
