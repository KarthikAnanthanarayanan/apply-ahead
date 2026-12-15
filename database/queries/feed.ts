import { type Database, databasePool, supabase } from "../client.js";

// Each null when its filter is off: the search words as word-start regular expressions, states as full names, work modes and employment
// types as stored.
export interface JobFilters {
  p_words: string[] | null;
  p_states: string[] | null;
  p_modes: string[] | null;
  p_types: string[] | null;
}

export interface FeedRow {
  job_id: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  apply_url: string | null;
  work_mode: string | null;
  employment_type: string | null;
  posted_at: string;
  pay: string | null;
}

// Newest posted first. after: the last row of the page before, as [posted_at, job_id]. userId: a signed-in user, whose
// graded jobs are left out; null for a visitor. posted_at comes back as ISO 8601 text to the microsecond (a Date keeps
// milliseconds), so a cursor finds its row again. A remote job passes every state.
export async function loadFeedRows(
  filters: JobFilters,
  limit: number,
  after: [string, string] | null,
  userId: string | null,
  db: Database = databasePool(),
): Promise<FeedRow[]> {
  const { rows } = await db.query<FeedRow>(
    `select j.id as job_id, j.title, j.company_name as company, j.city, j.state, j.apply_url, j.work_mode, j.employment_type,
            to_json(j.posted_at) #>> '{}' as posted_at, j.pay
     from jobs j
     where ($1::text[] is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all ($1))
       and ($2::text[] is null or j.work_mode = 'remote' or j.state = any ($2))
       and ($3::text[] is null or j.work_mode = any ($3))
       and ($4::text[] is null or j.employment_type = any ($4))
       and ($5::uuid is null
            or not exists (select 1 from job_matches m where m.user_id = $5 and m.job_id = j.id
                             and (m.match_score is not null or m.applied_at is not null)))
       and ($7::uuid is null or (j.posted_at, j.id) < ($6::timestamptz, $7))
     order by j.posted_at desc, j.id desc
     limit $8`,
    [filters.p_words, filters.p_states, filters.p_modes, filters.p_types, userId, after?.[0] ?? null, after?.[1] ?? null, limit],
  );
  return rows;
}

// The jobs loadFeedRows filters to, for every user: none left out.
export async function countFeed(filters: JobFilters, db: Database = databasePool()): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    `select count(*) as n
     from jobs j
     where ($1::text[] is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all ($1))
       and ($2::text[] is null or j.work_mode = 'remote' or j.state = any ($2))
       and ($3::text[] is null or j.work_mode = any ($3))
       and ($4::text[] is null or j.employment_type = any ($4))`,
    [filters.p_words, filters.p_states, filters.p_modes, filters.p_types],
  );
  return Number(rows[0]!.n);
}

// The work modes and employment types some job has.
export async function loadJobKinds(): Promise<{ workModes: string[]; employmentTypes: string[] }> {
  const { rows } = await databasePool().query<{ workModes: string[]; employmentTypes: string[] }>(
    `select array(select distinct work_mode from jobs where work_mode is not null) as "workModes",
            array(select distinct employment_type from jobs where employment_type is not null) as "employmentTypes"`,
  );
  return rows[0]!;
}

export async function countJobs(): Promise<number> {
  const { count, error } = await supabase.from("jobs").select("id", { count: "exact", head: true });
  if (error) throw new Error(`Could not count jobs: ${error.message}`);
  return count ?? 0;
}

// Boards whose last fetch worked.
export async function countActiveBoards(): Promise<number> {
  const { count, error } = await supabase
    .from("companies")
    .select("id", { count: "exact", head: true })
    .eq("fetch_failures", 0)
    .neq("job_board", "prosple"); // a job site isn't an employer
  if (error) throw new Error(`Could not count active boards: ${error.message}`);
  return count ?? 0;
}
