import { databasePool } from "../../../client.js";
import { type FeedRow, type JobFilters, PASSES_FILTERS } from "./feed.js";
import type { MatchCounts } from "../../../../server/jobBoards/feed/shared.js";

export interface MatchRow extends FeedRow {
  match_score: number | null; // null for a More roles job applied to before it was scored
  applied_at: string | null;
}

// Card colomns are the same as feed but with
export const CARD_COLUMNS = `j.id as job_id, j.title, j.company_name as company, j.city, j.state, j.apply_url,
            m.match_score, to_json(m.applied_at) #>> '{}' as applied_at,
            j.work_mode, j.employment_type, to_json(j.posted_at) #>> '{}' as posted_at, j.pay,
            (select t.ai from tailored_jobs t where t.user_id = m.user_id and t.job_id = m.job_id) as tailored_in`;

// A page of Yours, the user's scored matches not applied to, best first, after the cursor [match_score, job_id].
export async function loadYoursRows(
  filters: JobFilters,
  limit: number,
  after: [number, string] | null,
  userId: string,
): Promise<(MatchRow & { changed_at: Date })[]> {
  const { rows } = await databasePool().query<MatchRow & { changed_at: Date }>(
    `select ${CARD_COLUMNS}, j.changed_at
     from job_matches m
     join jobs j on j.id = m.job_id
     where ${PASSES_FILTERS}
       and m.user_id = $5 and m.applied_at is null and m.match_score is not null and j.apply_url is distinct from ''
       and ($7::uuid is null or (m.match_score, m.job_id) < ($6::smallint, $7))
     order by m.match_score desc, m.job_id desc
     limit $8`,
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

// How many jobs are in the user's Yours: scored and not applied to.
export async function countMatches(userId: string): Promise<number> {
  const { rows } = await databasePool().query<{ n: number }>(
    `select count(*)::int as n from job_matches m join jobs j on j.id = m.job_id
     where m.user_id = $1 and m.match_score is not null and m.applied_at is null and j.apply_url is distinct from ''`,
    [userId],
  );
  return rows[0]!.n;
}

// Each tab's job count for the filters: { yours: 12, more: 4031, applied: 3 }. More is every filtered job not in the other two. SIGNED IN
export async function countMatchViews(userId: string, filters: JobFilters): Promise<MatchCounts> {
  const { rows } = await databasePool().query<MatchCounts>(
    `with mine as (
       select m.applied_at, j.apply_url is distinct from '' as open
       from job_matches m
       join jobs j on j.id = m.job_id
       where ${PASSES_FILTERS}
         and m.user_id = $5 and (m.match_score is not null or m.applied_at is not null)
     )
     select (select count(*)::int from mine where applied_at is null and open) as yours,
            (select count(*)::int from jobs j where ${PASSES_FILTERS} and j.apply_url is distinct from '') - (select count(*)::int from mine where open) as more,
            (select count(*)::int from mine where applied_at is not null) as applied`,
    [filters.words ?? null, filters.states ?? null, filters.modes ?? null, filters.types ?? null, userId],
  );
  return rows[0]!;
}
