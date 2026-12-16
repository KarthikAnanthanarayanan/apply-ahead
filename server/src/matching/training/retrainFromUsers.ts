import { databasePool, supabase } from "../../../../database/client.js";
import { loadProfileForMatching } from "../../../../database/queries/profiles.js";
import { FEATURES, matchScore, type Model } from "../matching/matchFormula.js";
import { modelInUse, WEIGHT_COLUMNS } from "../matching/modelInUse.js";
import { matchingArgs } from "../matching/scoreMatches.js";
import { loadTrainingJobs, TEACHERS, type TrainingJob } from "./trainingSql.js";

const MIN_APPLIES = 300; // applies since the model in use was trained, from at least MIN_USERS users
const MIN_USERS = 50;
const CHECK_SHARE = 0.2; // the newest lessons, held back to check the new weights on

export type Lesson = TrainingJob & { userId: string };

// Nightly: learns weights from users' lessons, held within 20% of the ones in use, and saves them as a new match_models
// version when they put no more GOOD jobs below BAD ones on the newest lessons.
export async function retrainFromUsers(): Promise<string> {
  const now = new Date();
  const model = await modelInUse();
  const { rows: models } = await databasePool().query<{ version: number; trained_at: Date }>(
    "select version, trained_at from match_models order by version desc limit 1",
  );
  const { version, trained_at } = models[0]!;
  const { rows: teachers } = await databasePool().query<{ user_id: string; new_applies: number }>(TEACHERS, [trained_at]);
  const newApplies = teachers.reduce((sum, teacher) => sum + teacher.new_applies, 0);
  const newUsers = teachers.filter((teacher) => teacher.new_applies > 0).length;
  const feedback = `${newApplies} applies from ${newUsers} users since version ${version}`;
  if (newApplies < MIN_APPLIES || newUsers < MIN_USERS) return `not enough feedback: ${feedback}`;

  const lessons: Lesson[] = [];
  for (const { user_id } of teachers) {
    const params = matchingArgs(user_id, await loadProfileForMatching(user_id), model, now);
    if (params) for (const job of await loadTrainingJobs(params)) if (job.label) lessons.push({ ...job, userId: user_id });
  }
  lessons.sort((a, b) => a.at!.getTime() - b.at!.getTime());
  const cut = Math.round(lessons.length * (1 - CHECK_SHARE));
  const learned = withinReach(fit(lessons.slice(0, cut)), model);
  const [next, current] = [mistakes(lessons.slice(cut), learned), mistakes(lessons.slice(cut), model)];
  const checked = `${feedback}; mistakes on the newest ${lessons.length - cut} lessons: ${next.toFixed(4)} new, ${current.toFixed(4)} in use`;
  if (!(next <= current)) return `kept version ${version}: ${checked}`;

  const { error } = await supabase.from("match_models").insert({
    version: version + 1,
    trained_at: now.toISOString(),
    starting_point: learned.startingPoint,
    ...Object.fromEntries(FEATURES.map((feature) => [WEIGHT_COLUMNS[feature], learned.weights[feature]])),
  });
  if (error) throw new Error(`Could not save match model version ${version + 1}: ${error.message}`);
  return `saved version ${version + 1}: ${checked}`;
}

// Weighted logistic regression (GOOD 1, BAD 0) by gradient descent, on the features rescaled to mean 0 and sd 1.
export function fit(lessons: Lesson[]): Model {
  const mean = FEATURES.map((feature) => average(lessons.map((lesson) => lesson[feature])));
  const sd = FEATURES.map((feature, j) => Math.sqrt(average(lessons.map((lesson) => (lesson[feature] - mean[j]!) ** 2))) || 1);
  const rows = lessons.map((lesson) => FEATURES.map((feature, j) => (lesson[feature] - mean[j]!) / sd[j]!));
  const totalWeight = lessons.reduce((sum, lesson) => sum + lesson.weight!, 0);
  let start = 0;
  const weights = FEATURES.map(() => 0);
  for (let step = 0; step < 1000; step++) {
    let startSlope = 0;
    const slopes = FEATURES.map(() => 0);
    rows.forEach((row, i) => {
      const chance = 1 / (1 + Math.exp(-row.reduce((sum, value, j) => sum + value * weights[j]!, start)));
      const miss = (lessons[i]!.weight! * (chance - (lessons[i]!.label === "GOOD" ? 1 : 0))) / totalWeight;
      startSlope += miss;
      row.forEach((value, j) => (slopes[j]! += miss * value));
    });
    start -= startSlope;
    slopes.forEach((slope, j) => (weights[j]! -= slope));
  }
  const scaled = Object.fromEntries(FEATURES.map((feature, j) => [feature, weights[j]! / sd[j]!])) as Model["weights"];
  return { startingPoint: start - FEATURES.reduce((sum, feature, j) => sum + scaled[feature] * mean[j]!, 0), weights: scaled };
}

const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

// Each number held within 20% of the one in use, so a retrain moves the ranking only a little and no weight changes sign.
export function withinReach(learned: Model, current: Model): Model {
  return {
    startingPoint: near(learned.startingPoint, current.startingPoint),
    weights: Object.fromEntries(
      FEATURES.map((feature) => [feature, near(learned.weights[feature], current.weights[feature])]),
    ) as Model["weights"],
  };
}

const near = (value: number, now: number) => Math.min(now + Math.abs(now) * 0.2, Math.max(now - Math.abs(now) * 0.2, value));

// The share of each user's GOOD-BAD pairs scored the wrong way round (a tie counts half), averaged over the users with
// both; NaN when none has.
export function mistakes(lessons: Lesson[], model: Model): number {
  const shares: number[] = [];
  for (const theirs of Map.groupBy(lessons, (lesson) => lesson.userId).values()) {
    const goods = theirs.filter((lesson) => lesson.label === "GOOD").map((lesson) => matchScore(model, lesson).score);
    const bads = theirs.filter((lesson) => lesson.label === "BAD").map((lesson) => matchScore(model, lesson).score);
    if (goods.length === 0 || bads.length === 0) continue;
    let wrong = 0;
    for (const good of goods) for (const bad of bads) wrong += good < bad ? 1 : good === bad ? 0.5 : 0;
    shares.push(wrong / (goods.length * bads.length));
  }
  return shares.reduce((sum, share) => sum + share, 0) / shares.length;
}
