import { databasePool } from "../../client.js";
import { deleteCompanyJobsById } from "./ingest/jobs.js";
import type { Company } from "../../../server/jobBoards/ingest/ingestJobs.js";

// loads company data for sending to the board specific queues
export async function loadCompanies(): Promise<Company[]> {
  const { rows } = await databasePool().query<Company>(
    `select id, name, job_board, company_board_id, emptied_at from companies order by id`,
  );
  return rows;
}

// "job_board:company_board_id" is the unique key to identify every single company per board
export async function loadSavedBoardKeys(): Promise<Set<string>> {
  const { rows } = await databasePool().query<{ key: string }>(`select job_board || ':' || lower(company_board_id) as key from companies`);
  return new Set(rows.map((row) => row.key));
}

// insert companies after verifying
export async function insertCompanies(companies: Omit<Company, "id" | "emptied_at">[]): Promise<void> {
  await databasePool().query(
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

// A successful fetch: the company's fetch_failures go back to 0.
export async function resetFetchFailures(companyId: string): Promise<void> {
  await databasePool().query(`update companies set fetch_failures = 0 where id = $1`, [companyId]);
}

// The night the company's listing dropped, or null once it lists its jobs again.
export async function setEmptiedAt(companyId: string, emptiedAt: string | null): Promise<void> {
  await databasePool().query(`update companies set emptied_at = $2 where id = $1`, [companyId, emptiedAt]);
}

export async function setSyncedAt(companyId: string, syncedAt: string): Promise<void> {
  await databasePool().query(`update companies set synced_at = $2 where id = $1`, [companyId, syncedAt]);
}

// Adds one to the company's fetch_failures (nothing when it's gone).
export async function recordFetchFailure(companyId: string): Promise<void> {
  await databasePool().query(`update companies set fetch_failures = fetch_failures + 1 where id = $1`, [companyId]);
}

// Prosple is never deleted: it's a default board (added by a migration), not one discovery finds, so it wouldn't come back.
// Nor is any company of a board most of whose companies are failing: the board is down, not its companies gone.
export async function deleteCompaniesWithFetchFailures(minFailures: number): Promise<void> {
  const { rows } = await databasePool().query<{ id: string; jobs: string[] }>(
    `select c.id, array(select board_job_id from jobs where company_id = c.id) as jobs
     from companies c
     where fetch_failures >= $1 and job_board <> 'prosple' and job_board not in (
       select job_board from companies
       group by job_board
       having count(*) >= 3 and count(*) filter (where fetch_failures >= $1) > count(*) / 2)`,
    [minFailures],
  );
  for (const company of rows) await deleteCompanyJobsById(company.id, company.jobs);
  await databasePool().query(`delete from companies c where id = any ($1) and not exists (select 1 from jobs where company_id = c.id)`, [
    rows.map((company) => company.id),
  ]);
}
