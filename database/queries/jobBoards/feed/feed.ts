import { type Database, databasePool } from "../../../client.js";

// The search bar and filter chips, each null when off.
export interface JobFilters {
  words: string[] | null; // word-start regular expressions a job's title or company must all match: ["(^|\\W)react"]
  states: string[] | null; // full names: ["New South Wales", "Victoria"]
  modes: string[] | null; // work modes: ["remote", "hybrid"]
  types: string[] | null; // employment types: ["internship", "graduate"]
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
  tailored_in: "claude" | "chatgpt" | null; // the AI the user opened the job's Tailor prompt in
}

// $1-$4 are the filters, in JobFilters' order. A remote job passes every state.
const FILTERED_JOBS = `from jobs j
     where ($1::text[] is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all ($1))
       and ($2::text[] is null or j.work_mode = 'remote' or j.state = any ($2))
       and ($3::text[] is null or j.work_mode = any ($3))
       and ($4::text[] is null or j.employment_type = any ($4))`;

// Newest posted first. after: the last row of the page before, as [posted_at, job_id]. userId: a signed-in user, whose
// graded jobs are left out; null for a visitor. posted_at comes back as ISO 8601 text to the microsecond (a Date keeps
// milliseconds), so a cursor finds its row again.
export async function loadFeedRows(
  filters: JobFilters,
  limit: number,
  after: [string, string] | null,
  userId: string | null,
  db: Database = databasePool(),
): Promise<FeedRow[]> {
  const { rows } = await db.query<FeedRow>(
    `select j.id as job_id, j.title, j.company_name as company, j.city, j.state, j.apply_url, j.work_mode, j.employment_type,
            to_json(j.posted_at) #>> '{}' as posted_at, j.pay,
            (select t.ai from tailored_jobs t where t.user_id = $5 and t.job_id = j.id) as tailored_in
     ${FILTERED_JOBS}
       and ($5::uuid is null
            or not exists (select 1 from job_matches m where m.user_id = $5 and m.job_id = j.id
                             and (m.match_score is not null or m.applied_at is not null)))
       and ($7::uuid is null or (j.posted_at, j.id) < ($6::timestamptz, $7))
     order by j.posted_at desc, j.id desc
     limit $8`,
    [filters.words, filters.states, filters.modes, filters.types, userId, after?.[0] ?? null, after?.[1] ?? null, limit],
  );
  return rows;
}

// The jobs loadFeedRows filters to, for every user: none left out.
export async function countFeed(filters: JobFilters, db: Database = databasePool()): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n ${FILTERED_JOBS}`, [
    filters.words,
    filters.states,
    filters.modes,
    filters.types,
  ]);
  return rows[0]!.n;
}

// The landing page's numbers: jobs listed, employers whose board's last fetch worked (Prosple, a job site, isn't one),
// and the work modes and employment types some job has.
export async function loadStats(): Promise<{ jobs: number; employers: number; workModes: string[]; employmentTypes: string[] }> {
  const { rows } = await databasePool().query<{ jobs: number; employers: number; workModes: string[]; employmentTypes: string[] }>(
    `select (select count(*)::int from jobs) as jobs,
            (select count(*)::int from companies where fetch_failures = 0 and job_board <> 'prosple') as employers,
            array(select distinct work_mode from jobs where work_mode is not null) as "workModes",
            array(select distinct employment_type from jobs where employment_type is not null) as "employmentTypes"`,
  );
  return rows[0]!;
}
