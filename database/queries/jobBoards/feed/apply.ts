import { type Database, databasePool } from "../../../client.js";
import { type JobFilters, PASSES_FILTERS } from "./feed.js";
import { CARD_COLUMNS, type MatchRow } from "./matches.js";

// A page of Applied, most recently applied first, after the cursor [applied_at, job_id].
export async function loadAppliedRows(
  filters: JobFilters,
  limit: number,
  after: [string, string] | null,
  userId: string,
  db: Database = databasePool(),
): Promise<MatchRow[]> {
  const { rows } = await db.query<MatchRow>(
    `select ${CARD_COLUMNS}
     from job_matches m
     join jobs j on j.id = m.job_id
     where ${PASSES_FILTERS}
       and m.user_id = $5 and m.applied_at is not null
       and ($7::uuid is null or (m.applied_at, m.job_id) < ($6::timestamptz, $7))
     order by m.applied_at desc, m.job_id desc
     limit $8`,
    [filters.words, filters.states, filters.modes, filters.types, userId, after?.[0] ?? null, after?.[1] ?? null, limit],
  );
  return rows;
}

// The job's applied_at as saved ("2026-12-04T01:02:03+00:00", or null once un-applied), or undefined when the user
// has no profile or no such job (un-applying: no such match). A More roles job gets a match with no score; un-applying
// deletes such a match unless it holds feedback, so the job returns to More roles.
export async function setApplied(userId: string, jobId: string, appliedAt: string | null): Promise<string | null | undefined> {
  const { rows } = await databasePool().query<{ applied_at: string | null }>(
    appliedAt
      ? `insert into job_matches (user_id, job_id, applied_at) select p.id, j.id, $3::timestamptz from profiles p, jobs j where p.id = $1 and j.id = $2
         on conflict (user_id, job_id) do update set applied_at = excluded.applied_at
         returning to_json(applied_at) #>> '{}' as applied_at`
      : `with removed as (
           delete from job_matches where user_id = $1 and job_id = $2 and match_score is null and feedback_at is null
           returning null::text as applied_at
         ), kept as (
           update job_matches set applied_at = null
           where user_id = $1 and job_id = $2 and (match_score is not null or feedback_at is not null)
           returning null::text as applied_at
         )
         select applied_at from removed union all select applied_at from kept`,
    appliedAt ? [userId, jobId, appliedAt] : [userId, jobId],
  );
  return rows[0]?.applied_at;
}
