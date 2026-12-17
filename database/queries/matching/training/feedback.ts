import { databasePool, supabase } from "../../../client.js";

// The jobs the user saw that are in the top 20 of Yours: one more sighting each, at their best place.
export async function recordJobsSeen(userId: string, jobIds: string[]): Promise<number> {
  const { rowCount } = await databasePool().query(
    `update job_matches m
     set seen_count = m.seen_count + 1, best_pos = least(m.best_pos, top.pos), feedback_at = now()
     from (select job_id, row_number() over (order by match_score desc, job_id desc) as pos
           from job_matches
           where user_id = $1 and applied_at is null and match_score is not null
           order by match_score desc, job_id desc
           limit 20) top
     where m.user_id = $1 and m.job_id = top.job_id and m.job_id = any ($2::uuid[])`,
    [userId, jobIds],
  );
  return rowCount ?? 0;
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
