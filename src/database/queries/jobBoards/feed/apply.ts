import { databasePool } from "../../../client.js";
import { type JobFilters, PASSES_FILTERS } from "./feed.js";
import { CARD_COLUMNS, type MatchRow } from "./matches.js";

// Thrown by setApplied and clearApplied when the job doesn't exist.
export const jobNotFound = new Error("That job is no longer open.");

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

// Saves a job to Applied, marking it as feedback for retraining, at its place in Yours (null when it isn't there); throws jobNotFound when the job or the user's profile doesn't exist.
export async function setApplied(userId: string, jobId: string): Promise<void> {
  const { rowCount } = await databasePool().query(
    `insert into job_matches as m (user_id, job_id, applied_at, feedback_at, best_pos)
     select p.id, j.id, now(), now(),
            (select least(yours.pos, 32767)
             from (select job_id, row_number() over (order by match_score desc, job_id desc) as pos
                   from job_matches
                   where user_id = $1 and applied_at is null and match_score is not null) yours
             where yours.job_id = $2)
     from profiles p, jobs j where p.id = $1 and j.id = $2
     for key share of j -- waits for a nightly delete of the job, then finds it gone
     on conflict (user_id, job_id) do update set applied_at = excluded.applied_at, feedback_at = now(),
       best_pos = least(m.best_pos, excluded.best_pos)`,
    [userId, jobId],
  );
  if (rowCount === 0) throw jobNotFound;
}

// Delete job fromm apply if we didn't match it and user wrongly matched it
export async function clearApplied(userId: string, jobId: string): Promise<void> {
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
  if (rowCount === 0) throw jobNotFound;
}
