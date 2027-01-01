import { databasePool } from "../../../client.js";
import type { JobRow } from "../../../../server/jobBoards/ingest/ingestJobs.js";

export type StoredJobs = Map<
  string, // board_id
  {
    postedAt: string;
    description?: string | null;
    contentHash: string | null;
  }
>;

type JobSummaryRow = { clean_title: string; level: string | null };
type JobTitleRow = { clean_title: string };

// for deduping (withDescriptions for the nested descriptions board so we parse that descirption -> ad right after ingestion)
export async function loadStoredJobs(companyId: string, withDescriptions = false): Promise<StoredJobs> {
  // posted_at as PostgREST wrote it ("2027-12-14T00:00:00+00:00"): it can be saved again, and the content hash reads it
  const { rows } = await databasePool().query<Pick<JobRow, "board_job_id" | "posted_at" | "description"> & { content_hash: string | null }>(
    `select board_job_id, to_json(posted_at) #>> '{}' as posted_at, case when apply_url is distinct from '' then content_hash end as content_hash${withDescriptions ? ", description" : ""}
     from jobs
     where company_id = $1`,
    [companyId],
  );
  return new Map(
    rows.map((row) => [
      row.board_job_id,
      {
        postedAt: row.posted_at,
        description: row.description,
        contentHash: row.content_hash,
      },
    ]),
  );
}

export async function upsertJobRows(rows: Omit<JobRow, "raw">[]): Promise<void> {
  await databasePool().query(
    `insert into jobs (company_id, company_name, board_job_id, title, city, state, apply_url, description, ad, level, content_key,
                       clean_title, work_mode, employment_type, posted_at, pay, content_hash)
     select * from unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[],
                          $10::text[], $11::text[], $12::text[], $13::text[], $14::text[], $15::timestamptz[], $16::text[], $17::text[])
     on conflict (company_id, board_job_id) do update set
       company_name = excluded.company_name, title = excluded.title, city = excluded.city, state = excluded.state,
       apply_url = excluded.apply_url, description = excluded.description, ad = excluded.ad, level = excluded.level,
       content_key = excluded.content_key, clean_title = excluded.clean_title, work_mode = excluded.work_mode,
       employment_type = excluded.employment_type, posted_at = excluded.posted_at, pay = excluded.pay, content_hash = excluded.content_hash`,
    [
      rows.map((row) => row.company_id),
      rows.map((row) => row.company_name),
      rows.map((row) => row.board_job_id),
      rows.map((row) => row.title),
      rows.map((row) => row.city),
      rows.map((row) => row.state),
      rows.map((row) => row.apply_url),
      rows.map((row) => row.description),
      rows.map((row) => row.ad),
      rows.map((row) => row.level),
      rows.map((row) => row.content_key),
      rows.map((row) => row.clean_title),
      rows.map((row) => row.work_mode),
      rows.map((row) => row.employment_type),
      rows.map((row) => row.posted_at),
      rows.map((row) => row.pay),
      rows.map((row) => row.content_hash),
    ],
  );
}

// Deletes the company's closed jobs: those saved before that tonight's fetch no longer lists by ids
export async function deleteCompanyJobsById(companyId: string, boardJobIds: string[]): Promise<void> {
  await databasePool().query(
    `delete from jobs j
     where company_id = $1 and (board_job_id = any ($2::text[]) or apply_url = '')
       and not exists (select 1 from job_matches m where m.job_id = j.id and m.applied_at is not null)`,
    [companyId, boardJobIds],
  );
  await databasePool().query(`update jobs set apply_url = '' where company_id = $1 and board_job_id = any ($2::text[])`, [
    companyId,
    boardJobIds,
  ]);
}

export async function deleteUnsyncedJobs(days: number, workdayDays: number): Promise<void> {
  const { rows } = await databasePool().query<{ company_id: string; jobs: string[] }>(
    `select company_id, array_agg(board_job_id) as jobs from jobs
     where company_id in (
       select id from companies
       where job_board <> 'prosple' and synced_at < now() - make_interval(days => case when job_board = 'workday' then $2::int else $1::int end))
     group by company_id`,
    [days, workdayDays],
  );
  for (const company of rows) {
    await deleteCompanyJobsById(company.company_id, company.jobs);
    await databasePool().query(`update companies set synced_at = now() where id = $1`, [company.company_id]); // reset synced_at so theres no 7 day run-on
  }
}

// delete a job if another career site on the same server already has it, unless someone applied to it
export async function deleteDuplicateOracleJobs(): Promise<void> {
  await databasePool().query(
    `delete from jobs j using jobs kept
     where j.apply_url like '%.oraclecloud.com/%'
       and kept.board_job_id = j.board_job_id                                             -- same job id
       and split_part(kept.apply_url, '/sites/', 1) = split_part(j.apply_url, '/sites/', 1) -- same server
       and kept.company_id < j.company_id                                                 -- keep the lowest company id
       and not exists (select 1 from job_matches m where m.job_id = j.id and m.applied_at is not null)`,
  );
}

// finds jobs with no content embedding yet and uses cache logic
export async function loadUnembeddedJobContents(
  after: string | null,
  limit: number,
): Promise<{ content_key: string; title: string; ad: string }[]> {
  const { rows } = await databasePool().query<{ content_key: string; title: string; ad: string }>(
    `select distinct on (j.content_key) j.content_key, j.title, j.ad
     from jobs j
     where j.content_embedding is null
       and j.content_key is not null
       and j.ad is not null
       and ($1::text is null or j.content_key > $1)
     order by j.content_key, j.id
     limit $2`,
    [after, limit],
  );
  return rows;
}

// Gives every job without a content embedding whose content key is one of these its embedding.
export async function saveJobContentEmbeddings(rows: { content_key: string; embedding: string }[]): Promise<void> {
  await databasePool().query(
    `with locked as materialized (
       select j.id, e.embedding
       from jobs j, unnest($1::text[], $2::text[]) as e (content_key, embedding)
       where j.content_key = e.content_key
         and j.content_embedding is null
       order by j.id for update of j
     )
     update jobs j
     set content_embedding = locked.embedding::extensions.halfvec
     from locked
     where j.id = locked.id`,
    [rows.map((row) => row.content_key), rows.map((row) => row.embedding)],
  );
}

// One row for each clean title and level without a summary embedding (of these clean titles, or any), after after
// ([clean_title, level or ""]) in that order, at most limit: what its summary is built from (jobSummaryText).
export async function loadUnembeddedJobSummaries(
  cleanTitles: string[] | null,
  after: [string, string] | null,
  limit: number,
): Promise<JobSummaryRow[]> {
  const { rows } = await databasePool().query<JobSummaryRow>(
    `select j.clean_title, j.level
     from jobs j
     where j.summary_embedding is null
       and j.clean_title is not null
       and ($1::text[] is null or j.clean_title = any ($1))
       and ($2::text is null or (j.clean_title, coalesce(j.level, '')) > ($2, $3::text))
     group by j.clean_title, j.level
     order by j.clean_title, coalesce(j.level, '')
     limit $4`,
    [cleanTitles, after?.[0] ?? null, after?.[1] ?? null, limit],
  );
  return rows;
}

// Puts embeddign for every job without a summary embedding alike in clean title and level to one of these its embedding
export async function saveJobSummaryEmbeddings(rows: (JobSummaryRow & { embedding: string })[]): Promise<void> {
  await databasePool().query(
    `with locked as materialized (
       select j.id, e.embedding
       from jobs j, unnest($1::text[], $2::text[], $3::text[]) as e (clean_title, level, embedding)
       where j.clean_title = e.clean_title
         and j.level is not distinct from e.level
         and j.summary_embedding is null
       order by j.id for update of j
     )
     update jobs j
     set summary_embedding = locked.embedding::extensions.halfvec
     from locked
     where j.id = locked.id`,
    [rows.map((row) => row.clean_title), rows.map((row) => row.level), rows.map((row) => row.embedding)],
  );
}

// Get clean titles that aren't embedded (again cache logic)
export async function loadUnembeddedJobTitles(cleanTitles: string[] | null, after: string | null, limit: number): Promise<JobTitleRow[]> {
  const { rows } = await databasePool().query<JobTitleRow>(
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

// Saves these clean titles' embeddings in title_embeddings (cache logic again)
export async function saveJobTitleEmbeddings(rows: (JobTitleRow & { embedding: string })[]): Promise<void> {
  await databasePool().query(
    `insert into title_embeddings (title, embedding)
     select * from unnest($1::text[], $2::halfvec[])
     on conflict do nothing`,
    [rows.map((row) => row.clean_title), rows.map((row) => row.embedding)],
  );
}
