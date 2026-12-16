import { type Database, databasePool } from "../client.js";

export interface TailorJob {
  title: string;
  company_name: string | null;
  city: string | null;
  state: string | null;
  work_mode: string | null;
  ad: string | null;
  match_score: number | null; // the user's saved score for the job; null when it has none
}

// The job the user is tailoring their resume for, or null when it doesn't exist: a closed job is deleted at its next sync.
export async function loadTailorJob(userId: string, jobId: string, db: Database = databasePool()): Promise<TailorJob | null> {
  const { rows } = await db.query<TailorJob>(
    `select j.title, j.company_name, j.city, j.state, j.work_mode, j.ad, m.match_score
     from jobs j
     left join job_matches m on m.job_id = j.id and m.user_id = $1
     where j.id = $2`,
    [userId, jobId],
  );
  return rows[0] ?? null;
}
