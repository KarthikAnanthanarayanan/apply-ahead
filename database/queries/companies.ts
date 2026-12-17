import { supabase } from "../client.js";
import { loadAllRows } from "./pages.js";
import type { Company } from "../../server/jobBoards/ingest/ingestJobs.js";

const UPSERT_BATCH_SIZE = 50;

// loads company data for sending to the board specific queues
export async function loadCompanies(): Promise<Company[]> {
  return loadAllRows("companies", (from, to) =>
    supabase.from("companies").select("id, name, job_board, company_board_id, emptied_at").order("id").range(from, to),
  );
}

// "job_board:company_board_id" of every saved company, so discovery doesn't verify them again.
export async function loadSavedBoardKeys(): Promise<Set<string>> {
  const rows = await loadAllRows("companies", (from, to) =>
    supabase.from("companies").select("job_board, company_board_id").order("id").range(from, to),
  );
  return new Set(rows.map((row) => `${row.job_board}:${row.company_board_id.toLowerCase()}`));
}

export async function upsertCompanies(companies: object[]) {
  let failedBatches = 0;
  let failedRows = 0;
  for (let start = 0; start < companies.length; start += UPSERT_BATCH_SIZE) {
    const batch = companies.slice(start, start + UPSERT_BATCH_SIZE);
    const { error } = await supabase
      .from("companies")
      .upsert(batch, { onConflict: "job_board,company_board_id", ignoreDuplicates: true })
      .select("id");
    if (error) {
      failedBatches++;
      failedRows += batch.length;
    }
  }
  return { failedBatches, failedRows };
}

// The error's message, or null when it saved.
export async function updateCompany(companyId: string, changes: Record<string, unknown>): Promise<string | null> {
  const { error } = await supabase.from("companies").update(changes).eq("id", companyId);
  return error ? error.message : null;
}

// The company's fetch_failures, or null when it's gone; error is the message when it couldn't be read.
export async function loadFetchFailures(companyId: string): Promise<{ failures: number | null; error: string | null }> {
  const { data, error } = await supabase.from("companies").select("fetch_failures").eq("id", companyId).maybeSingle();
  if (error) return { failures: null, error: error.message };
  return { failures: data ? data.fetch_failures : null, error: null };
}

// Prosple, and careers sites read from their own API (Oracle's), aren't deleted for failing: they fail on purpose when
// their format changes, closing nothing, and deleting one would take every job with it.
const KEPT_WHEN_FAILING = ["prosple", "oracle"];

export async function deleteCompaniesWithFetchFailures(minFailures: number): Promise<void> {
  const { error } = await supabase
    .from("companies")
    .delete()
    .gte("fetch_failures", minFailures)
    .not("job_board", "in", `(${KEPT_WHEN_FAILING.join(",")})`)
    .select("job_board, company_board_id");
  if (error) throw new Error(`Could not delete companies: ${error.message}`);
}
