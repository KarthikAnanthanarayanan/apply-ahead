import { type Database, databasePool, supabase } from "../client.js";
import { quotedList, requestSizedBatches } from "./quotedList.js";
import { loadAllRows } from "./pages.js";

export type StoredJobs = Map<
  string, // board_id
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
  db: Database = databasePool(),
): Promise<{ content_key: string; title: string; ad: string | null }[]> {
  const { rows } = await db.query<{ content_key: string; title: string; ad: string | null }>(
    `select distinct on (j.raw_data ->> 'content_key') j.raw_data ->> 'content_key' as content_key, j.title, j.raw_data ->> 'ad' as ad
     from jobs j
     where j.content_embedding is null
       and j.raw_data ? 'content_key'
       and ($1::text[] is null or j.raw_data ->> 'content_key' = any ($1))
       and ($2::text is null or j.raw_data ->> 'content_key' > $2)
     order by j.raw_data ->> 'content_key', j.id
     limit $3`,
    [keys, after, limit],
  );
  return rows;
}

// One job for each clean title and level without a summary embedding, with its title: what its summary is built from
// (jobSummaryText). Every one of the first limit clean titles (of these, or any) after the clean title after.
export async function loadUnembeddedJobSummaries(
  cleanTitles: string[] | null,
  after: string | null,
  limit: number,
  db: Database = databasePool(),
): Promise<{ clean_title: string; level: string | null; title: string }[]> {
  const { rows } = await db.query<{ clean_title: string; level: string | null; title: string }>(
    `select distinct on (j.raw_data ->> 'clean_title', j.raw_data ->> 'level')
            j.raw_data ->> 'clean_title' as clean_title, j.title, j.raw_data ->> 'level' as level
     from jobs j
     where j.summary_embedding is null
       and j.raw_data ->> 'clean_title' in (
         select distinct u.raw_data ->> 'clean_title'
         from jobs u
         where u.summary_embedding is null
           and u.raw_data ? 'clean_title'
           and ($1::text[] is null or u.raw_data ->> 'clean_title' = any ($1))
           and ($2::text is null or u.raw_data ->> 'clean_title' > $2)
         order by 1
         limit $3
       )
     order by j.raw_data ->> 'clean_title', j.raw_data ->> 'level', j.id`,
    [cleanTitles, after, limit],
  );
  return rows;
}

// Gives every job without a summary embedding alike in clean title and level to one of these its embedding. How many jobs
// got one.
export async function saveJobSummaryEmbeddings(
  rows: { clean_title: string; level: string | null; embedding: string }[],
  db: Database = databasePool(),
): Promise<number> {
  const { rows: saved } = await db.query<{ jobs: number }>(
    `with saved as (
       update jobs j
       set summary_embedding = e.embedding::extensions.halfvec
       from unnest($1::text[], $2::text[], $3::text[]) as e (clean_title, level, embedding)
       where j.raw_data ->> 'clean_title' = e.clean_title
         and j.raw_data ->> 'level' is not distinct from e.level
         and j.summary_embedding is null
       returning 1
     )
     select count(*)::int as jobs from saved`,
    [rows.map((row) => row.clean_title), rows.map((row) => row.level), rows.map((row) => row.embedding)],
  );
  return saved[0]!.jobs;
}

// Gives every job without a content embedding whose content key is one of these its embedding. How many jobs got one.
export async function saveJobContentEmbeddings(rows: { key: string; embedding: string }[], db: Database = databasePool()): Promise<number> {
  const { rows: saved } = await db.query<{ jobs: number }>(
    `with saved as (
       update jobs j
       set content_embedding = e.embedding::extensions.vector
       from unnest($1::text[], $2::text[]) as e (content_key, embedding)
       where j.raw_data ->> 'content_key' = e.content_key
         and j.content_embedding is null
       returning 1
     )
     select count(*)::int as jobs from saved`,
    [rows.map((row) => row.key), rows.map((row) => row.embedding)],
  );
  return saved[0]!.jobs;
}
