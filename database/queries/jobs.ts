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
  const columns = `board_job_id, posted_at, content_hash${withDescriptions ? ", description" : ""}`;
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

// One job with an ad for each content key without a content embedding (of these keys, or any), after the key after in
// key order, at most limit, with its title and ad: what its content text is made from.
export async function loadUnembeddedJobContents(
  keys: string[] | null,
  after: string | null,
  limit: number,
  db: Database = databasePool(),
): Promise<{ content_key: string; title: string; ad: string }[]> {
  const { rows } = await db.query<{ content_key: string; title: string; ad: string }>(
    `select distinct on (j.content_key) j.content_key, j.title, j.ad
     from jobs j
     where j.content_embedding is null
       and j.content_key is not null
       and j.ad is not null
       and ($1::text[] is null or j.content_key = any ($1))
       and ($2::text is null or j.content_key > $2)
     order by j.content_key, j.id
     limit $3`,
    [keys, after, limit],
  );
  return rows;
}

// Gives every job without a content embedding whose content key is one of these its embedding. How many jobs got one.
export async function saveJobContentEmbeddings(
  rows: { content_key: string; embedding: string }[],
  db: Database = databasePool(),
): Promise<number> {
  const { rows: saved } = await db.query<{ jobs: number }>(
    `with saved as (
       update jobs j
       set content_embedding = e.embedding::extensions.vector
       from unnest($1::text[], $2::text[]) as e (content_key, embedding)
       where j.content_key = e.content_key
         and j.content_embedding is null
       returning 1
     )
     select count(*)::int as jobs from saved`,
    [rows.map((row) => row.content_key), rows.map((row) => row.embedding)],
  );
  return saved[0]!.jobs;
}

// Each clean title and level without a summary embedding: what its summary is built from (jobSummaryText). Every level of
// the first limit clean titles (of these, or any) after the clean title after.
export async function loadUnembeddedJobSummaries(
  cleanTitles: string[] | null,
  after: string | null,
  limit: number,
  db: Database = databasePool(),
): Promise<{ clean_title: string; level: string | null }[]> {
  const { rows } = await db.query<{ clean_title: string; level: string | null }>(
    `select distinct j.clean_title, j.level
     from jobs j
     where j.summary_embedding is null
       and j.clean_title in (
         select distinct u.clean_title
         from jobs u
         where u.summary_embedding is null
           and u.clean_title is not null
           and ($1::text[] is null or u.clean_title = any ($1))
           and ($2::text is null or u.clean_title > $2)
         order by 1
         limit $3
       )
     order by j.clean_title, j.level`,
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
       where j.clean_title = e.clean_title
         and j.level is not distinct from e.level
         and j.summary_embedding is null
       returning 1
     )
     select count(*)::int as jobs from saved`,
    [rows.map((row) => row.clean_title), rows.map((row) => row.level), rows.map((row) => row.embedding)],
  );
  return saved[0]!.jobs;
}

// Each clean title of jobs title_embeddings doesn't have (of these, or any), after the clean title after in order, at most
// limit.
export async function loadUnembeddedJobTitles(
  cleanTitles: string[] | null,
  after: string | null,
  limit: number,
  db: Database = databasePool(),
): Promise<{ clean_title: string }[]> {
  const { rows } = await db.query<{ clean_title: string }>(
    `select distinct j.clean_title
     from jobs j
     where j.clean_title is not null
       and not exists (select 1 from title_embeddings t where t.title = j.clean_title)
       and ($1::text[] is null or j.clean_title = any ($1))
       and ($2::text is null or j.clean_title > $2)
     order by j.clean_title
     limit $3`,
    [cleanTitles, after, limit],
  );
  return rows;
}

// Saves these clean titles' embeddings in title_embeddings, which every job with that clean title reads. How many were new.
export async function saveJobTitleEmbeddings(
  rows: { clean_title: string; embedding: string }[],
  db: Database = databasePool(),
): Promise<number> {
  const { rowCount } = await db.query(
    `insert into title_embeddings (title, embedding)
     select * from unnest($1::text[], $2::halfvec[])
     on conflict do nothing`,
    [rows.map((row) => row.clean_title), rows.map((row) => row.embedding)],
  );
  return rowCount!;
}
