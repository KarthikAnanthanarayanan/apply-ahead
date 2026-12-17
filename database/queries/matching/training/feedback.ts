import { databasePool, supabase } from "../../../client.js";

// If any of the jobIds are in teh top pos, increase seen and update top-pos
export async function recordJobsSeen(userId: string, jobIds: string[]): Promise<void> {
  await databasePool().query(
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
}

// Deletes feedback for
export async function deleteFeedbackBefore(before: string): Promise<void> {
  // delete jobs in "more feed"
  const deleted = await supabase.from("job_matches").delete().lt("feedback_at", before).is("match_score", null).is("applied_at", null);
  if (deleted.error) throw new Error(`Could not delete old feedback: ${deleted.error.message}`);

  // reset jobs in "yours OR applied feed"
  const cleared = await supabase.from("job_matches").update({ best_pos: null, seen_count: 0, feedback_at: null }).lt("feedback_at", before);
  if (cleared.error) throw new Error(`Could not delete old feedback: ${cleared.error.message}`);
}
