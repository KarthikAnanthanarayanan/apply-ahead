import { databasePool } from "../../../client.js";
import { type JobFilters, PASSES_FILTERS } from "./feed.js";
import { CARD_COLUMNS, type MatchRow } from "./matches.js";

// A page of Applied, most recently applied first, after the cursor [applied_at, job_id].
export async function loadAppliedRows(
  filters: JobFilters,
  limit: number,
  after: [string, string] | null,
  userId: string,
): Promise<MatchRow[]> {
  const { rows } = await databasePool().query<MatchRow>(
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

// Saves a job to job_matches!
export async function setApplied(userId: string, jobId: string, appliedAt: string): Promise<string | undefined> {
  const { rows } = await databasePool().query<{ applied_at: string }>(
    `insert into job_matches (user_id, job_id, applied_at)
     select p.id, j.id, $3::timestamptz from profiles p, jobs j where p.id = $1 and j.id = $2
     on conflict (user_id, job_id) do update set applied_at = excluded.applied_at
     returning to_json(applied_at) #>> '{}' as applied_at`,
    [userId, jobId, appliedAt],
  );
  return rows[0]?.applied_at;
}

// Delete job fromm apply if we didn't match it and user wrongly matched it
export async function clearApplied(userId: string, jobId: string): Promise<boolean> {
  const { rowCount } = await databasePool().query(
    `with removed as ( -- if job was originally in more roles feed
       delete from job_matches where user_id = $1 and job_id = $2 and match_score is null and feedback_at is null returning 1
     ), kept as ( -- if job was originally in yours feed
       update job_matches set applied_at = null
       where user_id = $1 and job_id = $2 and (match_score is not null or feedback_at is not null) returning 1
     )
     select 1 from removed union all select 1 from kept`,
    [userId, jobId],
  );
  return rowCount === 1;
}

// The job's score in the user's Yours, or null when it isn't there: where a job moved back from Applied has gone.
export async function loadYoursScore(userId: string, jobId: string): Promise<number | null> {
  const { rows } = await databasePool().query<{ match_score: number | null }>(
    `select match_score from job_matches where user_id = $1 and job_id = $2 and applied_at is null`,
    [userId, jobId],
  );
  return rows[0]?.match_score ?? null;
}
