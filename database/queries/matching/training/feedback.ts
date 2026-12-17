import { databasePool, supabase } from "../../../client.js";

// What users do with the jobs they're shown, kept on their job_matches row (migration 0105) to retrain the match model
// on: the best place it reached in Yours, sessions seen, and when (feedback_at). Whether they applied is applied_at.

// The jobs the user saw in a session (the first 50 given): each in the top 20 of their Yours list counts one more
// sighting at its place. The number recorded.
export async function recordJobsSeen(userId: string, jobIds: string[]): Promise<number> {
  const { rows } = await databasePool().query<{ recorded: number }>(
    `with seen as (
       update job_matches m
       set seen_count = least(m.seen_count + 1, 32767),
           best_pos = least(m.best_pos, yours.pos::smallint),
           feedback_at = now()
       from (select s.job_id,
                    1 + (select count(*)::int
                         from job_matches o
                         where o.user_id = s.user_id and o.applied_at is null and o.match_score is not null
                           and (o.match_score, o.job_id) > (s.match_score, s.job_id)) as pos
             from job_matches s
             where s.user_id = $1 and s.applied_at is null and s.match_score is not null
               and s.job_id = any (($2::uuid[])[1:50])) yours
       where m.user_id = $1 and m.job_id = yours.job_id and yours.pos <= 20
       returning 1
     )
     select count(*)::int as recorded from seen`,
    [userId, jobIds],
  );
  return rows[0]!.recorded;
}

// The user applied to the job: records the best place it reached in Yours, its place now if it has a score. Nothing
// when the user has no profile or the job doesn't exist.
export async function recordApply(userId: string, jobId: string): Promise<void> {
  await databasePool().query(
    `insert into job_matches as m (user_id, job_id, best_pos, feedback_at)
     select $1::uuid, $2::uuid,
            (select (1 + (select count(*)
                          from job_matches o
                          where o.user_id = s.user_id and o.applied_at is null and o.match_score is not null
                            and o.job_id <> s.job_id
                            and (o.match_score, o.job_id) > (s.match_score, s.job_id)))::smallint
             from job_matches s
             where s.user_id = $1 and s.job_id = $2 and s.match_score is not null),
            now()
     where exists (select 1 from profiles where id = $1) and exists (select 1 from jobs where id = $2)
     on conflict (user_id, job_id) do update
       set best_pos = least(m.best_pos, excluded.best_pos),
           feedback_at = now()`,
    [userId, jobId],
  );
}

// Forgets the feedback not updated since before: a row held only for it is deleted, any other loses it. The number of
// rows forgotten.
export async function deleteFeedbackBefore(before: string): Promise<number> {
  const deleted = await supabase
    .from("job_matches")
    .delete({ count: "exact" })
    .lt("feedback_at", before)
    .is("match_score", null)
    .is("applied_at", null);
  if (deleted.error) throw new Error(`Could not delete old feedback: ${deleted.error.message}`);
  const cleared = await supabase
    .from("job_matches")
    .update({ best_pos: null, seen_count: 0, feedback_at: null }, { count: "exact" })
    .lt("feedback_at", before);
  if (cleared.error) throw new Error(`Could not delete old feedback: ${cleared.error.message}`);
  return (deleted.count ?? 0) + (cleared.count ?? 0);
}
