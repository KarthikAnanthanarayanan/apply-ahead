import { DAY_MS } from "../../shared/utils.js";

// What real users did with the jobs they were shown (job_matches' feedback), turned into GOOD/BAD lessons, each weighted,
// that the match model learns from (retrainFromUsers.ts).

// Feedback from an account younger than this is ignored: a throwaway account can't push the weights around.
const MIN_ACCOUNT_AGE_MS = DAY_MS;
// More applies than BURST_APPLIES within BURST_MS is clicking, not choosing: those applies are ignored.
const BURST_APPLIES = 3;
const BURST_MS = 60_000;
// A job seen in the top SEEN_NEAR_TOP_PLACES of Yours in this many sessions, never applied to, is a mild "no".
const SEEN_WITHOUT_APPLYING_SESSIONS = 2;
const SEEN_NEAR_TOP_PLACES = 20;
const SEEN_WITHOUT_APPLYING_WEIGHT = 0.25;
const MOST_AN_APPLY_COUNTS = 3;

export interface FeedbackRow {
  user_id: string;
  job_id: string;
  best_pos: number | null; // the best place the job reached in their Yours list (1 is the top); null outside Yours
  seen_count: number; // sessions it was seen in, in the top 20 of Yours
  outcome: number; // 1 applied (applied_at set), 0 not: only seen, or an apply taken back (Undo or Move back)
  updated_at: Date;
  account_created: Date;
}

export interface Lesson {
  userId: string;
  jobId: string;
  label: "GOOD" | "BAD";
  weight: number; // how much this lesson counts: 2 counts as much as two lessons of 1
  at: Date; // when it happened: the newest lessons are kept back to check the new weights on
}

// Each user's lessons, after the safety guards: accounts under a day old are skipped, and applies made in a burst are
// dropped. A user is kept only with at least one GOOD and one BAD lesson, since learning compares the two.
export function lessonsByUser(feedback: FeedbackRow[], now: Date): Map<string, Lesson[]> {
  const rowsByUser = new Map<string, FeedbackRow[]>();
  for (const row of feedback) rowsByUser.set(row.user_id, [...(rowsByUser.get(row.user_id) ?? []), row]);
  const result = new Map<string, Lesson[]>();
  for (const [userId, theirRows] of rowsByUser) {
    if (now.getTime() - theirRows[0]!.account_created.getTime() < MIN_ACCOUNT_AGE_MS) continue;
    const burstJobIds = appliesInABurst(theirRows);
    const lessons: Lesson[] = [];
    for (const row of theirRows) {
      if (row.outcome === 1 && burstJobIds.has(row.job_id)) continue;
      // Jobs at the top get applied to partly for being there, so an apply counts more the further down it was found:
      // log2(place + 1), at most MOST_AN_APPLY_COUNTS. Seen near the top often and never applied to: a mild BAD.
      const lesson = { userId: row.user_id, jobId: row.job_id, at: row.updated_at };
      const place = row.best_pos;
      const applyWeight = place === null ? MOST_AN_APPLY_COUNTS : Math.min(MOST_AN_APPLY_COUNTS, Math.log2(place + 1));
      if (row.outcome === 1) lessons.push({ ...lesson, label: "GOOD", weight: applyWeight });
      else if (row.seen_count >= SEEN_WITHOUT_APPLYING_SESSIONS && place !== null && place <= SEEN_NEAR_TOP_PLACES)
        lessons.push({ ...lesson, label: "BAD", weight: SEEN_WITHOUT_APPLYING_WEIGHT });
    }
    if (lessons.some((lesson) => lesson.label === "GOOD") && lessons.some((lesson) => lesson.label === "BAD")) result.set(userId, lessons);
  }
  return result;
}

export function appliesInABurst(rows: FeedbackRow[]): Set<string> {
  const applies = rows.filter((row) => row.outcome === 1).sort((a, b) => a.updated_at.getTime() - b.updated_at.getTime());
  const inBurst = new Set<string>();
  let windowStart = 0;
  for (let windowEnd = 0; windowEnd < applies.length; windowEnd++) {
    const endTime = applies[windowEnd]!.updated_at.getTime();
    while (endTime - applies[windowStart]!.updated_at.getTime() > BURST_MS) windowStart++;
    if (windowEnd - windowStart + 1 > BURST_APPLIES) for (let i = windowStart; i <= windowEnd; i++) inBurst.add(applies[i]!.job_id);
  }
  return inBurst;
}
