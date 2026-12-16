import { databasePool } from "../../../../database/client.js";
import { saveMatchModel } from "../../../../database/queries/matchModels.js";
import { loadProfileForMatching } from "../../../../database/queries/profiles.js";
import { FEATURES, matchScore, type Model } from "../matching/matchFormula.js";
import { modelInUse } from "../matching/modelInUse.js";
import { featureArgs } from "../matching/scoreMatches.js";
import { loadTrainingJobs, TEACHERS, type TrainingJob } from "./trainingSql.js";

const MIN_APPLIES = 300; // min applies across 50 users for wide sample
const MIN_USERS = 50; // same but user count for wide sample
const CHECK_SHARE = 0.2; // the newest lessons FOR final validation

export type Lesson = TrainingJob & { label: "GOOD" | "BAD"; userId: string };

// Function that runs nightly for retraining the weights based on user's clicks and saves to match_models
export async function retrainFromUsers(): Promise<string> {
  const now = new Date();
  const model = await modelInUse(); // get current model in use

  // [
  //   { user_id: "a1b2…", new_applies: 7 },
  //   { user_id: "c3d4…", new_applies: 0 },   // has older feedback, but no applies since the prev model was gotten
  //   { user_id: "e5f6…", new_applies: 12 },
  // ]
  const { rows: teachers } = await databasePool().query<{ user_id: string; new_applies: number }>(TEACHERS, [model.trainedAt]);
  const newApplies = teachers.reduce((sum, teacher) => sum + teacher.new_applies, 0); // totalApplies
  const newUsers = teachers.filter((teacher) => teacher.new_applies > 0).length; // totalUsers
  const feedback = `${newApplies} applies from ${newUsers} users since version ${model.version}`;
  if (newApplies < MIN_APPLIES || newUsers < MIN_USERS) return `not enough feedback: ${feedback}`; // guardrail for training

  // convert to feature args which are also positional
  //   params:  ["a1b2…", 1, "early", ["Role: data analyst. Level: entry.", null], ["data analyst", "software engineer"]]
  //   lessons: [
  //     { job_id: "j91…", roleMatch: 0.93, titleMatch: 0.88, resumeFitVsYourAverage: 0.4, notYourLevel: 0, label: "GOOD", weight: 2, at: 2026-12-10T03:12:00Z, userId: "a1b2…" },
  //     { job_id: "j47…", roleMatch: 0.71, titleMatch: 0.52, resumeFitVsYourAverage: -0.6, notYourLevel: 1, label: "BAD", weight: 0.25, at: 2026-12-12T08:40:00Z, userId: "a1b2…" },
  //     ...every teacher's lessons, in one list
  //   ]
  const lessons: Lesson[] = [];
  for (const { user_id } of teachers) {
    const params = featureArgs(user_id, await loadProfileForMatching(user_id), now); // get user's profile for wanted_roles, level, YOE, education
    if (params) for (const job of await loadTrainingJobs(params)) if (job.label) lessons.push({ ...job, userId: user_id }); // load jobs calculated by the user's profile and put in format
  }

  lessons.sort((a, b) => a.at.getTime() - b.at.getTime());
  const cut = Math.round(lessons.length * (1 - CHECK_SHARE));
  const learned = withinReach(fit(lessons.slice(0, cut)), model);
  const next = mistakes(lessons.slice(cut), learned);
  const current = mistakes(lessons.slice(cut), model);
  if (Number.isNaN(next) || Number.isNaN(current)) return `kept version ${model.version}: not enough GOOD/BAD pairs to compare`;
  const checked = `${feedback}; mistakes on the newest ${lessons.length - cut} lessons: ${next.toFixed(4)} new, ${current.toFixed(4)} in use`;
  if (next > current) return `kept version ${model.version}: ${checked}`;
  await saveMatchModel(model.version + 1, now, learned);
  return `saved version ${model.version + 1}: ${checked}`;
}

// Weighted logistic regression (GOOD 1, BAD 0) by gradient descent.
export function fit(lessons: Lesson[]): Model {
  // 1. Standardise the features to mean 0 and sd 1
  const mean = FEATURES.map((feature) => average(lessons.map((lesson) => lesson[feature])));
  const sd = FEATURES.map((feature, j) => Math.sqrt(average(lessons.map((lesson) => (lesson[feature] - mean[j]) ** 2))) || 1);
  const rows = lessons.map((lesson) => ({
    features: FEATURES.map((feature, j) => (lesson[feature] - mean[j]) / sd[j]),
    good: lesson.label === "GOOD" ? 1 : 0,
    weight: lesson.weight,
  }));
  const totalWeight = lessons.reduce((sum, lesson) => sum + lesson.weight, 0);

  // 2. Gradient descent
  let start = 0;
  const weights = FEATURES.map(() => 0);
  for (let step = 0; step < 1000; step++) {
    let startSlope = 0;
    const slopes = FEATURES.map(() => 0);
    for (const row of rows) {
      let evidence = start;
      for (let j = 0; j < FEATURES.length; j++) evidence += row.features[j] * weights[j];
      const miss = (row.weight * (1 / (1 + Math.exp(-evidence)) - row.good)) / totalWeight;
      startSlope += miss;
      for (let j = 0; j < FEATURES.length; j++) slopes[j] += miss * row.features[j];
    }
    start -= startSlope;
    for (let j = 0; j < FEATURES.length; j++) weights[j] -= slopes[j];
  }

  // 3. Convert back to the original scale
  const scaled = {} as Model["weights"];
  let shift = 0;
  for (const [j, feature] of FEATURES.entries()) {
    scaled[feature] = weights[j] / sd[j];
    shift += scaled[feature] * mean[j];
  }
  return { startingPoint: start - shift, weights: scaled };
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

// Each user's share of GOOD-BAD pairs scored the wrong way round (a tie counts half), averaged; NaN when no user has a pair.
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
