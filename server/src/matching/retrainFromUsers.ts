import { supabase } from "../../../database/client.js";
import { loadProfileForScoring } from "../../../database/queries/profiles.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { query, queryInParallel } from "../shared/database.js";
import { learnWeights, limitEachMove, mistakeScore, placesInList, whyNotBetter } from "./learnWeights.js";
import { evidenceTotal, FEATURES, matchScore, MODEL, type MatchFormula } from "./matchFormula.js";
import { modelInUse, type MatchModelRow } from "./modelInUse.js";
import { scoringArgs, scoringInputs } from "./scoreMatches.js";
import { featuresOf, loadFeatures, type ScoredJob } from "./shortlist.js";
import { lessonsByUser, type FeedbackRow, type Lesson } from "./userFeedback.js";

// Retrains the match model nightly (worker: recalibrate-matching) from job_matches' feedback alone, and saves the new
// weights as a new match_models version when, held within 20% of the current ones, they make no more mistakes on the
// newest feedback than the model in use.

// Applies needed since the current weights were trained, from at least MIN_USERS users so a handful can't steer everyone.
const MIN_ACTIONS = 300;
const MIN_USERS = 50;
// The most lessons one user gives a retrain: their most recent.
const MAX_LESSONS_PER_USER = 25;
// The newest share of lessons, kept back to check the new weights on.
const CHECK_SHARE = 0.2;

interface UserForLearning {
  jobs: ScoredJob[];
  placeOfJob: Map<string, number>;
  lessons: Lesson[];
}

const lessonKey = (lesson: Lesson) => `${lesson.userId}|${lesson.jobId}`;

// The average mistake score of these weights over the users with GOOD and BAD lessons the filter lets through.
function averageMistakes(users: UserForLearning[], formula: MatchFormula, include: (lesson: Lesson) => boolean): number {
  const scores: number[] = [];
  for (const user of users) {
    const labelled = user.lessons.filter(include).map((lesson) => ({ id: lesson.jobId, label: lesson.label }));
    if (!labelled.some((job) => job.label === "GOOD") || labelled.every((job) => job.label === "GOOD")) continue;
    // Their Yours list as these weights would make it.
    const scored = user.jobs.map((job) => {
      const evidence = evidenceTotal(formula, featuresOf(job));
      return { id: job.job_id, evidence, score: matchScore(evidence) };
    });
    scored.sort((a, b) => b.score - a.score || b.evidence - a.evidence || (a.id < b.id ? 1 : -1));
    const overCutoff = scored.filter((job) => job.score >= formula.cutoff).length;
    const list = scored.slice(0, Math.max(formula.minYours, overCutoff));
    scores.push(mistakeScore(labelled, placesInList(list)));
  }
  return scores.length === 0 ? NaN : scores.reduce((sum, score) => sum + score, 0) / scores.length;
}

export async function retrainFromUsers(): Promise<{
  outcome: "not enough feedback" | "no usable lessons" | "kept the current weights" | "saved new weights";
  details: string[];
}> {
  const now = new Date();
  const current = await modelInUse();
  const inUse = current.formula;
  // Every job_matches row with feedback, with when its account was made (for the new-account guard).
  const { rows } = await query<FeedbackRow>(
    `select f.user_id, f.job_id, f.best_pos, f.seen_count,
            (f.applied_at is not null)::int as outcome,
            f.feedback_at as updated_at, u.created_at as account_created
     from job_matches f join auth.users u on u.id = f.user_id
     where f.feedback_at is not null`,
    [],
  );
  const recent = rows.filter((row) => row.outcome !== 0 && row.updated_at.getTime() >= current.trainedAt.getTime());
  const recentUsers = new Set(recent.map((row) => row.user_id)).size;
  const trained = current.trainedAt.toISOString().slice(0, 10);
  const seen = `${recent.length} applies from ${recentUsers} users since version ${current.version} (${trained})`;
  if (recent.length < MIN_ACTIONS || recentUsers < MIN_USERS)
    return { outcome: "not enough feedback", details: [seen, `retraining needs ${MIN_ACTIONS} from ${MIN_USERS} users`] };

  // Every user with lessons, with their open jobs' signals as their scoring run reads them.
  const users: UserForLearning[] = [];
  for (const [userId, lessons] of lessonsByUser(rows, now)) {
    const jobs = await Promise.all([loadProfileForScoring(userId), loadLatestResumeProfile(userId)])
      .then(([loaded, parsed]) => {
        const inputs = scoringInputs(loaded, parsed, now);
        return inputs ? loadFeatures({ query: queryInParallel }, scoringArgs(userId, inputs, inUse)) : null;
      })
      .catch(() => null);
    if (!jobs) continue;
    const placeOfJob = new Map(jobs.map((job, i) => [job.job_id, i]));
    const usable = lessons
      .filter((lesson) => placeOfJob.has(lesson.jobId))
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, MAX_LESSONS_PER_USER);
    if (usable.some((lesson) => lesson.label === "GOOD") && usable.some((lesson) => lesson.label === "BAD"))
      users.push({ jobs, placeOfJob, lessons: usable });
  }
  // Split by time: the oldest to learn from, the newest CHECK_SHARE to check the result on.
  const oldestFirst = users.flatMap((user) => user.lessons).sort((a, b) => a.at.getTime() - b.at.getTime() || (a.jobId < b.jobId ? -1 : 1));
  const cut = Math.round(oldestFirst.length * (1 - CHECK_SHARE));
  const [learnFrom, checkOn] = [oldestFirst.slice(0, cut), oldestFirst.slice(cut)];
  if (learnFrom.length === 0 || checkOn.length === 0) return { outcome: "no usable lessons", details: [seen] };
  const forLearning = new Set(learnFrom.map(lessonKey));

  const learned = learnWeights(
    users.map((user) => ({
      signals: user.jobs.map((job) => {
        const features = featuresOf(job);
        return FEATURES.map((feature) => features[feature]);
      }),
      labelled: user.lessons
        .filter((lesson) => forLearning.has(lessonKey(lesson)))
        .map((lesson) => ({ job: user.placeOfJob.get(lesson.jobId)!, label: lesson.label, weight: lesson.weight })),
    })),
    { ...MODEL.learnedWith, yoursSize: inUse.minYours },
  );
  const limited = limitEachMove({ ...inUse, ...learned }, inUse);

  const check = {
    next: averageMistakes(users, limited, (lesson) => !forLearning.has(lessonKey(lesson))),
    now: averageMistakes(users, inUse, (lesson) => !forLearning.has(lessonKey(lesson))),
  };
  const whyNot = whyNotBetter(check.next, check.now);
  const details = [
    seen,
    `${learnFrom.length} lessons from ${users.length} users to learn from, the newest ${checkOn.length} kept back`,
    `mistakes on the newest 20%: ${check.next.toFixed(4)} with the new weights, ${check.now.toFixed(4)} with version ${current.version}'s`,
  ];
  if (whyNot) return { outcome: "kept the current weights", details: [...details, `newest 20% of feedback: ${whyNot}`] };

  // A version already saved with this number is an error, so two runs can't both save it.
  const model: MatchModelRow = {
    version: current.version + 1,
    trained_at: now.toISOString(),
    starting_point: limited.startingPoint,
    weights: limited.weights,
  };
  const { error } = await supabase.from("match_models").insert(model);
  if (error) throw new Error(`Could not save match model version ${model.version}: ${error.message}`);
  return { outcome: "saved new weights", details: [...details, `saved as version ${current.version + 1}`] };
}
