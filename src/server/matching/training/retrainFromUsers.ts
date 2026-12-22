import { databasePool } from "../../../database/client.js";
import { saveMatchModel } from "../../../database/queries/matching/training/matchModels.js";
import { loadProfileForMatching } from "../../../database/queries/matching/profile/profiles.js";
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
  if (newApplies < MIN_APPLIES || newUsers < MIN_USERS) return;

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
  const stats: { mean: number; sd: number }[] = [];

  // [
  //   { job_id: "j22…", userId: "a1b2…", roleMatch: 0.93, resumeFitVsYourAverage: 0.4,  titleMatch: 0.88, notYourLevel: 0, label: "GOOD", weight: 1,    at: 2027-11-28T09:14:00Z },
  //   { job_id: "j08…", userId: "c3d4…", roleMatch: 0.71, resumeFitVsYourAverage: -0.6, titleMatch: 0.52, notYourLevel: 1, label: "BAD",  weight: 0.25, at: 2027-11-30T21:30:00Z },
  //   { job_id: "j63…", userId: "a1b2…", roleMatch: 0.88, resumeFitVsYourAverage: 1.2,  titleMatch: 0.79, notYourLevel: 0, label: "GOOD", weight: 2,    at: 2027-12-03T13:15:00Z },
  //   ...
  // ]
  for (const feature of FEATURES) {
    let sum = 0;
    for (const lesson of learnFrom) sum += lesson[feature];

    const mean = sum / learnFrom.length;

    let squares = 0;
    for (const lesson of learnFrom) squares += (lesson[feature] - mean) ** 2;

    stats.push({ mean, sd: Math.sqrt(squares / learnFrom.length) || 1 });
  }

  // standarsises each of those 4 featurs and outputs a num as seen below (scaled is just a parallel indexed array)
  // [
  //   [ 2.3,  0.4,  1.1, -0.5],   // lesson 1: role match well above average
  //   [ 0.1, -0.6, -0.8,  2.0],   // lesson 2: wrong level (1, when most lessons are 0)
  //   ...
  // ]
  const scaled = learnFrom.map((lesson) => FEATURES.map((feature, j) => (lesson[feature] - stats[j].mean) / stats[j].sd));
  let totalWeight = 0;
  for (const lesson of learnFrom) totalWeight += lesson.weight;

  // 5b. Gradient descent: each step moves the starting point and every weight against the slope of the weighted misses
  let start = 0; // initial int (-31...)
  const weights = FEATURES.map(() => 0); // set all the features weights to 0 to initialise

  for (let step = 0; step < STEPS; step++) {
    // loop nudges each weight over a 1000 iterations based on how badly we miss
    let startSlope = 0; // same as slopes but for starting point
    const slopes = FEATURES.map(() => 0); // how much we nudge a weight in a direction based on how bad we miss

    for (let i = 0; i < learnFrom.length; i++) {
      let evidence = start;

      for (let j = 0; j < FEATURES.length; j++) evidence += scaled[i][j] * weights[j];

      // miss = importance × (chance − target) / totalWeight
      const miss = (learnFrom[i].weight * (1 / (1 + Math.exp(-evidence)) - (learnFrom[i].label === "GOOD" ? 1 : 0))) / totalWeight;

      startSlope += miss; // increment startSlope by the average of misses (no scale its not a weight but a constant and the feature of that weight is 1 liek how the feature of weigth is feature)
      for (let j = 0; j < FEATURES.length; j++) slopes[j] += miss * scaled[i][j];
    }

    start -= startSlope; // The slope points in the direction that would make the misses worse, so you step the opposite way
    for (let j = 0; j < FEATURES.length; j++) weights[j] -= slopes[j];
  }

  // 5c. Back to the original scale: unscale each weight!
  let shift = 0;
  for (let j = 0; j < FEATURES.length; j++) {
    weights[j] /= stats[j].sd;
    shift += weights[j] * stats[j].mean;
  }

  // 6. Keep each learned number within 20% of the value in use
  const capped = (old: number, learned: number) => {
    const lower = old - Math.abs(old) * REACH;
    const upper = old + Math.abs(old) * REACH;
    if (learned < lower) return lower;
    if (learned > upper) return upper;
    return learned;
  };
  start = capped(inUse.startingPoint, start - shift);
  for (let j = 0; j < FEATURES.length; j++) weights[j] = capped(inUse.weights[FEATURES[j]], weights[j]);

  // 7. Count each model's mistakes: a student's GOOD job scored no higher than one of their BAD jobs
  const learned: Model = { startingPoint: start, weights: { ...inUse.weights } };
  for (let j = 0; j < FEATURES.length; j++) learned.weights[FEATURES[j]] = weights[j]; // overwrite old model with new weights

  let learnedWrong = 0;
  let inUseWrong = 0;
  for (const good of checkOn) {
    // loop through the newest 20% of jobs
    if (good.label !== "GOOD") continue;
    for (const bad of checkOn) {
      if (bad.label !== "BAD" || bad.userId !== good.userId) continue;
      if (matchScore(learned, good) <= matchScore(learned, bad)) learnedWrong++;
      if (matchScore(inUse, good) <= matchScore(inUse, bad)) inUseWrong++;
    }
  }

  // 8. Keep the model in use unless the learned one makes fewer mistakes; then save it as the next version
  if (learnedWrong >= inUseWrong) return;
  await saveModel(inUse.version + 1, now, learned);
}
