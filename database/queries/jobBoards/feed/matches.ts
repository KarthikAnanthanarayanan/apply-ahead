import { type Database, databasePool, supabase } from "../../../client.js";
import type { FeedRow, JobFilters } from "./feed.js";

const FOREIGN_KEY_VIOLATION = "23503";

export interface MatchRow extends FeedRow {
  match_score: number | null; // null for a More roles job applied to before it was scored
  applied_at: string | null;
}

// yours: every match not applied to, whatever its score; applied: the user's Clicked list. More roles is the feed's
// other jobs.
// One page of a view: yours best score first, applied most recently applied first; any other view lists nothing.
// after: where the page starts, the last row of the page before: [match_score, job_id] in Yours, [applied_at, job_id] in
// Applied.
// Timestamps come back as ISO 8601 text to the microsecond (a Date keeps milliseconds), so a cursor finds its row again.
export async function loadMatchRows(
  {
    userId,
    view,
    limit,
    after,
    filters,
  }: {
    userId: string;
    view: "yours" | "applied";
    limit: number;
    after: [number | string, string] | null;
    filters: JobFilters;
  },
  db: Database = databasePool(),
): Promise<MatchRow[]> {
  const { rows } = await db.query<MatchRow>(
    `select j.id as job_id, j.title, j.company_name as company, j.city, j.state, j.apply_url,
            m.match_score, to_json(m.applied_at) #>> '{}' as applied_at,
            j.work_mode, j.employment_type, to_json(j.posted_at) #>> '{}' as posted_at, j.pay,
            (select t.ai from tailored_jobs t where t.user_id = m.user_id and t.job_id = m.job_id) as tailored_in
     from job_matches m
     join jobs j on j.id = m.job_id
     where m.user_id = $1
       and (($3 = 'yours' and m.applied_at is null and m.match_score is not null)
            or ($3 = 'applied' and m.applied_at is not null))
       and ($6::uuid is null
            or ($3 = 'yours' and (m.match_score, m.job_id) < ($4::smallint, $6))
            or ($3 = 'applied' and (m.applied_at, m.job_id) < ($5::timestamptz, $6)))
       and ($7::text[] is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all ($7))
       and ($8::text[] is null or j.work_mode = 'remote' or j.state = any ($8))
       and ($9::text[] is null or j.work_mode = any ($9))
       and ($10::text[] is null or j.employment_type = any ($10))
     order by case when $3 = 'applied' then m.applied_at end desc,
              case when $3 = 'yours' then m.match_score end desc,
              m.job_id desc
     limit $2`,
    [
      userId,
      limit,
      view,
      view === "yours" ? (after?.[0] ?? null) : null,
      view === "applied" ? (after?.[0] ?? null) : null,
      after?.[1] ?? null,
      filters.words,
      filters.states,
      filters.modes,
      filters.types,
    ],
  );
  return rows;
}

// The user's matches of these jobs, as loadMatchRows gives each, best first.
export async function loadMatchCards(userId: string, jobIds: string[], db: Database = databasePool()): Promise<MatchRow[]> {
  const { rows } = await db.query<MatchRow>(
    `select j.id as job_id, j.title, j.company_name as company, j.city, j.state, j.apply_url,
            m.match_score, to_json(m.applied_at) #>> '{}' as applied_at,
            j.work_mode, j.employment_type, to_json(j.posted_at) #>> '{}' as posted_at, j.pay,
            (select t.ai from tailored_jobs t where t.user_id = m.user_id and t.job_id = m.job_id) as tailored_in
     from job_matches m
     join jobs j on j.id = m.job_id
     where m.user_id = $1 and m.job_id = any ($2::uuid[])
       and (m.match_score is not null or m.applied_at is not null)
     order by m.match_score desc nulls last, m.job_id desc`,
    [userId, jobIds],
  );
  return rows;
}

export async function countMatches(userId: string): Promise<number> {
  const { count, error } = await supabase
    .from("job_matches")
    .select("job_id", { count: "exact", head: true })
    .eq("user_id", userId)
    .or("match_score.not.is.null,applied_at.not.is.null");
  if (error) throw new Error(`Could not count matches: ${error.message}`);
  return count ?? 0;
}

// How many jobs each list holds: Yours (every match not applied to), More roles (the feed's jobs not graded for the
// user) and Clicked (applied), with the search words and filters on, if any.
export async function countMatchViews(
  userId: string,
  filters?: JobFilters,
  db: Database = databasePool(),
): Promise<{ yours: number; more: number; applied: number }> {
  const { rows } = await db.query<{ yours: string; more: string; applied: string }>(
    `with mine as (
       select m.applied_at
       from job_matches m
       join jobs j on j.id = m.job_id
       where m.user_id = $1 and (m.match_score is not null or m.applied_at is not null)
         and ($5::text[] is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all ($5))
         and ($2::text[] is null or j.work_mode = 'remote' or j.state = any ($2))
         and ($3::text[] is null or j.work_mode = any ($3))
         and ($4::text[] is null or j.employment_type = any ($4))
     )
     select (select count(*) from mine where applied_at is null) as yours,
            (select count(*)
             from jobs j
             where ($5::text[] is null or (j.title || ' ' || coalesce(j.company_name, '')) ~* all ($5))
               and ($2::text[] is null or j.work_mode = 'remote' or j.state = any ($2))
               and ($3::text[] is null or j.work_mode = any ($3))
               and ($4::text[] is null or j.employment_type = any ($4)))
              - (select count(*) from mine) as more,
            (select count(*) from mine where applied_at is not null) as applied`,
    [userId, filters?.states ?? null, filters?.modes ?? null, filters?.types ?? null, filters?.words ?? null],
  );
  const counts = rows[0]!;
  return { yours: Number(counts.yours), more: Number(counts.more), applied: Number(counts.applied) };
}

// Marks the user's job applied at a time, or not applied with null. Its applied_at as saved, or undefined when the job
// doesn't exist (or the user has no profile). A job the user has no match for (one from More roles) gets a match with no
// score, which the next matching run scores; moving it back deletes that match (unless it holds feedback, which keeps
// it without a score), so the job returns to More roles.
export async function setApplied(userId: string, jobId: string, appliedAt: string | null): Promise<string | null | undefined> {
  if (appliedAt === null) {
    const { data: removed, error } = await supabase
      .from("job_matches")
      .delete()
      .eq("user_id", userId)
      .eq("job_id", jobId)
      .is("match_score", null)
      .is("feedback_at", null)
      .select("job_id");
    if (error) throw new Error(`Could not update the match: ${error.message}`);
    if (removed.length > 0) return null;
  }
  const { data, error } = await supabase
    .from("job_matches")
    .update({ applied_at: appliedAt })
    .eq("user_id", userId)
    .eq("job_id", jobId)
    .select("applied_at")
    .maybeSingle();
  if (error) throw new Error(`Could not update the match: ${error.message}`);
  if (data || appliedAt === null) return data ? data.applied_at : undefined;

  const { data: added, error: addError } = await supabase
    .from("job_matches")
    .insert({ user_id: userId, job_id: jobId, applied_at: appliedAt })
    .select("applied_at")
    .single();
  if (addError?.code === FOREIGN_KEY_VIOLATION) return undefined; // no such job, or no profile
  if (addError) throw new Error(`Could not save the job to Applied: ${addError.message}`);
  return added.applied_at;
}
