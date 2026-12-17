import { type Database, databasePool } from "../../client.js";
import type { Company } from "../../../server/jobBoards/ingest/ingestJobs.js";

// loads company data for sending to the board specific queues
export async function loadCompanies(db: Database = databasePool()): Promise<Company[]> {
  const { rows } = await db.query<Company>(`select id, name, job_board, company_board_id, emptied_at from companies order by id`);
  return rows;
}

// "job_board:company_board_id" is the unique key to identify every single company per board
export async function loadSavedBoardKeys(db: Database = databasePool()): Promise<Set<string>> {
  const { rows } = await db.query<{ key: string }>(`select job_board || ':' || lower(company_board_id) as key from companies`);
  return new Set(rows.map((row) => row.key));
}

// insert companies after verifying
export async function insertCompanies(companies: Omit<Company, "id" | "emptied_at">[], db: Database = databasePool()): Promise<void> {
  await db.query(
    `insert into companies (name, job_board, company_board_id)
     select * from unnest($1::text[], $2::text[], $3::text[])
     on conflict (job_board, company_board_id) do nothing`,
    [
      companies.map((company) => company.name),
      companies.map((company) => company.job_board),
      companies.map((company) => company.company_board_id),
    ],
  );
}

export async function updateCompany(
  companyId: string,
  changes: { fetch_failures?: number; emptied_at?: string | null },
  db: Database = databasePool(),
): Promise<void> {
  const columns = Object.keys(changes);
  await db.query(`update companies set ${columns.map((column, i) => `${column} = $${i + 2}`).join(", ")} where id = $1`, [
    companyId,
    ...Object.values(changes),
  ]);
}

// The company's fetch_failures after adding one, or null when it's gone.
export async function recordFetchFailure(companyId: string, db: Database = databasePool()): Promise<number | null> {
  const { rows } = await db.query<{ fetch_failures: number }>(
    `update companies set fetch_failures = fetch_failures + 1 where id = $1 returning fetch_failures`,
    [companyId],
  );
  return rows[0]?.fetch_failures ?? null;
}

// Prosple is never deleted: it's a default board (added by a migration), not one discovery finds, so it wouldn't come back.
export async function deleteCompaniesWithFetchFailures(minFailures: number, db: Database = databasePool()): Promise<void> {
  await db.query(`delete from companies where fetch_failures >= $1 and job_board <> 'prosple'`, [minFailures]);
}
