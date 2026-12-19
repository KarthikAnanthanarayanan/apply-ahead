import { databasePool } from "../../../client.js";

// If any of the jobIds are in teh top pos, increase seen and update top-pos
export async function recordJobsSeen(userId: string, jobIds: string[]): Promise<void> {
  await databasePool().query(
    // locked in job id order, as scoring does: in the plan's own order, two writes to the same user's jobs could deadlock
    `with locked as materialized (
       select job_id from job_matches where user_id = $1 and job_id = any ($2::uuid[]) order by job_id for update
     )
     update job_matches m
     set seen_count = least(m.seen_count + 1, 32767), best_pos = least(m.best_pos, top.pos), feedback_at = now()
     from (select job_id, row_number() over (order by match_score desc, job_id desc) as pos
           from job_matches
           where user_id = $1 and applied_at is null and match_score is not null
           order by match_score desc, job_id desc
           limit 20) top
     where m.user_id = $1 and m.job_id = top.job_id and m.job_id in (select job_id from locked)`,
    [userId, jobIds],
  );
}

// Forgets feedback older than before: rows held only for feedback are deleted, the rest keep their place but lose their feedback.
export async function deleteFeedbackBefore(before: string): Promise<void> {
  // delete jobs in "more feed"
  await databasePool().query(`delete from job_matches where feedback_at < $1 and match_score is null and applied_at is null`, [before]);

  // reset jobs in "yours OR applied feed"
  await databasePool().query(`update job_matches set best_pos = null, seen_count = 0, feedback_at = null where feedback_at < $1`, [before]);
}
