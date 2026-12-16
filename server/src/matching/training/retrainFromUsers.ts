import { databasePool } from "../../../../database/client.js";
import { saveMatchModel } from "../../../../database/queries/matchModels.js";
import { loadProfileForMatching } from "../../../../database/queries/profiles.js";
import { FEATURES, matchScore, type Model } from "../matching/matchFormula.js";
import { modelInUse } from "../matching/modelInUse.js";
import { featureArgs } from "../matching/scoreMatches.js";
import { loadTrainingJobs, TEACHERS } from "./trainingSql.js";

const MIN_APPLIES = 300; // min applies across 50 users for wide sample
const MIN_USERS = 50; // same but user count for wide sample
const CHECK_SHARE = 0.2; // the newest lessons FOR final validation
const STEPS = 1000; // gradient descent steps
const REACH = 0.2; // each learned number stays within 20% of the one in use

// Runs nightly and learns weights from users' clicks and saves them as the next match_models version when they make fewer
// mistakes than the model in use. Tests pass their own database.
export async function retrainFromUsers(
  loadModel = modelInUse,
  loadProfile = loadProfileForMatching,
  loadJobs = loadTrainingJobs,
  saveModel = saveMatchModel,
  pool = databasePool(),
) {
  const now = new Date();

  // 1. Load the model in use: { version: 11, trainedAt, startingPoint: -38.065, weights: { roleMatch: 31.68, ... } }
  const inUse = await loadModel();

  // 2. Load the teachers, [{ user_id: "a1b2…", new_applies: 7 }, ...], and stop without enough applies since inUse
  const { rows: teachers } = await pool.query<{ user_id: string; new_applies: number }>(TEACHERS, [inUse.trainedAt]);
  let newApplies = 0;
  let newUsers = 0;
  for (const teacher of teachers) {
    newApplies += teacher.new_applies;
    if (teacher.new_applies > 0) newUsers++;
  }
  const feedback = `${newApplies} applies from ${newUsers} users since version ${inUse.version}`;
  if (newApplies < MIN_APPLIES || newUsers < MIN_USERS) return `not enough feedback: ${feedback}`;

  // 3. Every teacher's jobs with a lesson: { job_id, roleMatch: 0.93, ..., label: "GOOD", weight: 2, at, userId: "a1b2…" }
  const lessons = [];
  for (const { user_id } of teachers) {
    const params = featureArgs(user_id, await loadProfile(user_id), now);
    if (params) for (const job of await loadJobs(params)) if (job.label) lessons.push({ ...job, userId: user_id });
  }

  // 4. Oldest first: the oldest 80% lessons (job_matches + features) to learn from, the newest 20% to check on
  lessons.sort((a, b) => a.at.getTime() - b.at.getTime());
  const cut = Math.round(lessons.length * (1 - CHECK_SHARE));
  const learnFrom = lessons.slice(0, cut);
  const checkOn = lessons.slice(cut);

  // 5. Learn weights from learnFrom by weighted logistic regression (GOOD 1, BAD 0)

  // 5a. Standardise each feature to mean 0 and sd 1 (an sd of 0 counts as 1): SO ONE FEATURE DOESN'T COUNT AGGRESSIVELY BUT THE DISTNACE FROM THEIR AVG DOES
  const mean: number[] = [];
  const sd: number[] = [];
  for (let j = 0; j < FEATURES.length; j++) {
    let sum = 0;
    for (const lesson of learnFrom) sum += lesson[FEATURES[j]];
    mean[j] = sum / learnFrom.length;
    let squares = 0;
    for (const lesson of learnFrom) squares += (lesson[FEATURES[j]] - mean[j]) ** 2;
    sd[j] = Math.sqrt(squares / learnFrom.length) || 1;
  }
  const scaled = learnFrom.map((lesson) => FEATURES.map((feature, j) => (lesson[feature] - mean[j]) / sd[j]));
  let totalWeight = 0;
  for (const lesson of learnFrom) totalWeight += lesson.weight;

  // 5b. Gradient descent: each step moves the starting point and every weight against the slope of the weighted misses
  let start = 0;
  const weights = FEATURES.map(() => 0);
  for (let step = 0; step < STEPS; step++) {
    let startSlope = 0;
    const slopes = FEATURES.map(() => 0);
    for (let i = 0; i < learnFrom.length; i++) {
      let evidence = start;
      for (let j = 0; j < FEATURES.length; j++) evidence += scaled[i][j] * weights[j];
      const miss = (learnFrom[i].weight * (1 / (1 + Math.exp(-evidence)) - (learnFrom[i].label === "GOOD" ? 1 : 0))) / totalWeight;
      startSlope += miss;
      for (let j = 0; j < FEATURES.length; j++) slopes[j] += miss * scaled[i][j];
    }
    start -= startSlope;
    for (let j = 0; j < FEATURES.length; j++) weights[j] -= slopes[j];
  }

  // 5c. Back to the original scale: each weight over its sd, the starting point less each weight times its mean
  let shift = 0;
  for (let j = 0; j < FEATURES.length; j++) {
    weights[j] /= sd[j];
    shift += weights[j] * mean[j];
  }

  // 6. Clamp each number to within 20% of the one in use, so a retrain moves the ranking a little and no weight changes sign
  const startReach = Math.abs(inUse.startingPoint) * REACH;
  const learned: Model = {
    startingPoint: Math.min(inUse.startingPoint + startReach, Math.max(inUse.startingPoint - startReach, start - shift)),
    weights: { ...inUse.weights },
  };
  for (let j = 0; j < FEATURES.length; j++) {
    const weightInUse = inUse.weights[FEATURES[j]];
    const reach = Math.abs(weightInUse) * REACH;
    learned.weights[FEATURES[j]] = Math.min(weightInUse + reach, Math.max(weightInUse - reach, weights[j]));
  }

  // 7. On checkOn, each user's share of GOOD-BAD pairs scored the wrong way round (a tie counts half) under each model,
  //    averaged over the users with a pair; stop when none has one
  const byUser = new Map<string, typeof checkOn>();
  for (const lesson of checkOn) {
    if (!byUser.has(lesson.userId)) byUser.set(lesson.userId, []);
    byUser.get(lesson.userId)!.push(lesson);
  }
  let learnedShares = 0;
  let inUseShares = 0;
  let usersWithPairs = 0;
  for (const theirs of byUser.values()) {
    let pairs = 0;
    let learnedWrong = 0;
    let inUseWrong = 0;
    for (const good of theirs) {
      if (good.label !== "GOOD") continue;
      for (const bad of theirs) {
        if (bad.label !== "BAD") continue;
        pairs++;
        const learnedGap = matchScore(learned, good).score - matchScore(learned, bad).score;
        const inUseGap = matchScore(inUse, good).score - matchScore(inUse, bad).score;
        learnedWrong += learnedGap < 0 ? 1 : learnedGap === 0 ? 0.5 : 0;
        inUseWrong += inUseGap < 0 ? 1 : inUseGap === 0 ? 0.5 : 0;
      }
    }
    if (pairs === 0) continue;
    learnedShares += learnedWrong / pairs;
    inUseShares += inUseWrong / pairs;
    usersWithPairs++;
  }
  if (usersWithPairs === 0) return `kept version ${inUse.version}: not enough GOOD/BAD pairs to compare`;
  const learnedMistakes = learnedShares / usersWithPairs;
  const inUseMistakes = inUseShares / usersWithPairs;

  // 8. Keep the model in use unless the learned one makes fewer mistakes; then save it as the next version
  const checked = `${feedback}; mistakes on the newest ${checkOn.length} lessons: ${learnedMistakes.toFixed(4)} new, ${inUseMistakes.toFixed(4)} in use`;
  if (learnedMistakes >= inUseMistakes) return `kept version ${inUse.version}: ${checked}`;
  await saveModel(inUse.version + 1, now, learned);
  return `saved version ${inUse.version + 1}: ${checked}`;
}
