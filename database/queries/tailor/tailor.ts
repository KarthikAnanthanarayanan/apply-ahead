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
