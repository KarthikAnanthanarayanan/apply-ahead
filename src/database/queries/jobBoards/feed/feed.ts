import { databasePool } from "../../../client.js";
import type { STATE_NAMES } from "../../../../server/jobBoards/ingest/parse/australianLocation.js";
import type { EmploymentType, WorkMode } from "../../../../server/jobBoards/ingest/parse/workModeJobTypeAndDate.js";
import type { TailorAi } from "../../tailor/tailor.js";

// The search bar and filter chips, each null when off.
export interface JobFilters {
  words?: string[]; // word-start regular expressions a job's title, company or location must all match: ["(^|\\W)react"]
  states?: (typeof STATE_NAMES)[keyof typeof STATE_NAMES][]; // full names: ["New South Wales", "Victoria"]
  modes?: WorkMode[]; // work modes: ["remote", "hybrid"]
  types?: EmploymentType[]; // employment types: ["internship", "graduate"]
}

export interface FeedRow {
  job_id: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  apply_url: string | null;
  work_mode: WorkMode | null;
  employment_type: EmploymentType | null;
  posted_at: string;
  pay: string | null;
  tailored_in: TailorAi | null; // the AI the user opened the job's Tailor prompt in
}

// $1-$4 are the filters, in JobFilters' order. A remote job passes every state
// NULL handled at the start + title, location, work_mode, employment_type
export const PASSES_FILTERS = `($1::text[] is null or concat_ws(' ', j.title, j.company_name, j.city, j.state) ~* all ($1))
       and ($2::text[] is null or j.work_mode = 'remote' or j.state = any ($2))
       and ($3::text[] is null or j.work_mode = any ($3))
       and ($4::text[] is null or j.employment_type = any ($4))`;

// loads rows based on filters
export async function loadFeedRows(
  filters: JobFilters,
  limit: number,
  after: [string, string] | null,
  userId: string | null,
): Promise<FeedRow[]> {
  const { rows } = await databasePool().query<FeedRow>(
    `with page as materialized (
       select j.id
       from jobs j
       where ${PASSES_FILTERS} and j.apply_url is distinct from ''
         and ($5::uuid is null
              or not exists (select 1 from job_matches m where m.user_id = $5 and m.job_id = j.id
                               and (m.match_score is not null or m.applied_at is not null)))
         and ($7::uuid is null or (j.posted_at, j.id) < ($6::timestamptz, $7))
       order by j.posted_at desc, j.id desc
       limit $8
     )
     select j.id as job_id, j.title, j.company_name as company, j.city, j.state, j.apply_url, j.work_mode, j.employment_type,
            to_json(j.posted_at) #>> '{}' as posted_at, j.pay,
            (select t.ai from tailored_jobs t where t.user_id = $5 and t.job_id = j.id) as tailored_in
     from page
     join jobs j on j.id = page.id
     order by j.posted_at desc, j.id desc`,
    [
      filters.words ?? null,
      filters.states ?? null,
      filters.modes ?? null,
      filters.types ?? null,
      userId,
      after?.[0] ?? null,
      after?.[1] ?? null,
      limit,
    ],
  );
  return rows;
}

// Total number of jobs in others feed as per these filters (signed out)
export async function countFeed(filters: JobFilters): Promise<number> {
  const { rows } = await databasePool().query<{ n: number }>(
    `select count(*)::int as n from jobs j where ${PASSES_FILTERS} and j.apply_url is distinct from ''`,
    [filters.words ?? null, filters.states ?? null, filters.modes ?? null, filters.types ?? null],
  );
  return rows[0]!.n;
}

// The landing page's stats like jobs and boards,
export async function loadStats(): Promise<{ jobs: number; employers: number }> {
  const { rows } = await databasePool().query<{ jobs: number; employers: number }>(
    `select (select count(*)::int from jobs where apply_url is distinct from '') as jobs,
            (select count(distinct company_name)::int from jobs where apply_url is distinct from '') as employers`,
  );
  return rows[0]!;
}
