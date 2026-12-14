import { supabase } from "../client.js";
import { quotedList, requestSizedBatches } from "./quotedList.js";
import { loadAllRows } from "./pages.js";

export type StoredJobs = Map<
  string,
  {
    postedAt: string;
    description?: string | null;
    contentHash: string | null;
  }
>;

export async function loadStoredJobs(companyId: string, withDescriptions = false): Promise<StoredJobs> {
  const columns = `board_job_id, posted_at, content_hash${withDescriptions ? ", description:raw_data->>description" : ""}`;
  const rows = await loadAllRows("stored jobs", (from, to) =>
    supabase.from("jobs").select(columns).eq("company_id", companyId).order("board_job_id").range(from, to),
  );
  return new Map(
    (rows as unknown as Record<string, string | null>[]).map((row) => [
      row.board_job_id!,
      {
        postedAt: row.posted_at!,
        description: row.description,
        contentHash: row.content_hash,
      },
    ]),
  );
}

// The error's message, or null when they saved.
export async function upsertJobRows(rows: object[]): Promise<string | null> {
  const { error } = await supabase.from("jobs").upsert(rows, { onConflict: "company_id,board_job_id" });
  return error ? error.message : null;
}

export async function deleteCompanyJobsById(companyId: string, boardJobIds: string[]): Promise<void> {
  for (const batch of requestSizedBatches(boardJobIds)) {
    const { error } = await supabase.from("jobs").delete().eq("company_id", companyId).filter("board_job_id", "in", quotedList(batch));
    if (error) throw new Error(`Could not delete closed jobs: ${error.message}`);
  }
}

// One job for each content key without a content embedding (of these keys, or any), after the key after in key
// order, at most limit, with its title and ad: what its content text is made from.
export async function loadUnembeddedJobContents(
  keys: string[] | null,
  after: string | null,
  limit: number,
): Promise<{ content_key: string; title: string; ad: string | null }[]> {
  const { data, error } = await supabase.rpc("unembedded_job_contents", { p_keys: keys, p_after: after, p_limit: limit });
  if (error) throw new Error(`Could not load unembedded job contents: ${error.message}`);
  return data as { content_key: string; title: string; ad: string | null }[];
}

// The summaries of jobs without a summary embedding (of these summaries, or any), after the summary after in order, at
// most limit.
export async function loadUnembeddedJobSummaries(summaries: string[] | null, after: string | null, limit: number): Promise<string[]> {
  const { data, error } = await supabase.rpc("unembedded_job_summaries", { p_summaries: summaries, p_after: after, p_limit: limit });
  if (error) throw new Error(`Could not load unembedded job summaries: ${error.message}`);
  return (data as { summary: string }[]).map((row) => row.summary);
}

// Gives every job without a summary embedding whose summary is one of these its embedding. How many jobs got one.
export async function saveJobSummaryEmbeddings(rows: { summary: string; embedding: string }[]): Promise<number> {
  const { data, error } = await supabase.rpc("save_job_summary_embeddings", {
    p_summaries: rows.map((row) => row.summary),
    p_embeddings: rows.map((row) => row.embedding),
  });
  if (error) throw new Error(`Could not save job summary embeddings: ${error.message}`);
  return data as number;
}

// Gives every job without a content embedding whose content key is one of these its embedding. How many jobs got one.
export async function saveJobContentEmbeddings(rows: { key: string; embedding: string }[]): Promise<number> {
  const { data, error } = await supabase.rpc("save_job_content_embeddings", {
    p_keys: rows.map((row) => row.key),
    p_embeddings: rows.map((row) => row.embedding),
  });
  if (error) throw new Error(`Could not save job content embeddings: ${error.message}`);
  return data as number;
}
