import { FEATURES, type Feature, type MatchFormula } from "../matching/matchFormula.js";

// How the match model learns its weights from people's GOOD/BAD labelled jobs (lessonsFromFeedback.ts), and how a set of
// weights is judged: its mistake score, the share of GOOD jobs ranked below a job that isn't GOOD. retrainFromUsers.ts
// calls learnWeights, then keeps the result only when its mistake score on held-back feedback is no worse.

type Label = "GOOD" | "BAD";

export interface Person {
  signals: number[][]; // every open job's signals, in FEATURES order
  labelled: { job: number; label: Label; weight: number }[]; // their labelled jobs: a place in signals, a label, how much it counts
}

// Signals whose weight must keep its sign however learning goes, because common sense says which way they point: a
// closer summary or title never counts against a job, and a job not at the user's level never counts for one.
const SIGN_LIMITS: Partial<Record<Feature, "positive" | "negative">> = {
  roleMatch: "positive",
  titleMatch: "positive",
  notYourLevel: "negative",
};
export const SMALLEST_LIMITED_WEIGHT = 0.01;
const SIGN_PUSH_BACK = 1000;

const FIRST_GUESS_RESTRAINT = 0.1;
const CHANCE_FIT_RESTRAINT = 1e-6; // all but none: two numbers fitted on every label

// ---- Judging a set of weights

// Each listed job's place, 0 at the top. Jobs with the same score share the place of the first of them: the list
// can't tell them apart.
export function placesInList(list: { id: string; score: number }[]): Map<string, number> {
  const places = new Map<string, number>();
  const firstPlaceOfScore = new Map<number, number>();
  list.forEach((job, i) => {
    if (!firstPlaceOfScore.has(job.score)) firstPlaceOfScore.set(job.score, i);
    places.set(job.id, firstPlaceOfScore.get(job.score)!);
  });
  return places;
}

const OFF_THE_LIST = Number.MAX_SAFE_INTEGER;

// The mistake score of a list for one person's labelled jobs (lower is better, 0 is perfect): the share of GOOD-BAD
// pairs in the wrong order. A tie counts half a mistake, and a mistake whose GOOD job is off the list altogether counts
// double.
export function mistakeScore(labelled: { id: string; label: Label }[], places: Map<string, number>): number {
  const goods = labelled.filter((job) => job.label === "GOOD");
  const bads = labelled.filter((job) => job.label === "BAD");
  let mistakes = 0;
  for (const good of goods) {
    const goodPlace = places.get(good.id) ?? OFF_THE_LIST;
    for (const bad of bads) {
      const badPlace = places.get(bad.id) ?? OFF_THE_LIST;
      const right = goodPlace < badPlace ? 1 : goodPlace === badPlace ? 0.5 : 0;
      mistakes += (1 - right) * (goodPlace === OFF_THE_LIST ? 2 : 1);
    }
  }
  const pairs = goods.length * bads.length;
  return pairs > 0 ? mistakes / pairs : 0;
}

// ---- Keeping learning safe

// The new weights with each number kept within 20% of the weights in use now, so one retrain can only change the
// ranking a little. A weight in use now of 0 can't move. A sign-limited weight keeps its sign.
export function limitEachMove<T extends Pick<MatchFormula, "startingPoint" | "weights">>(
  learned: T,
  current: Pick<MatchFormula, "startingPoint" | "weights">,
): T {
  const weights = { ...learned.weights };
  for (const feature of FEATURES) weights[feature] = withinReach(learned.weights[feature], current.weights[feature]);
  return keepSigns({ ...learned, startingPoint: withinReach(learned.startingPoint, current.startingPoint), weights });
}

function withinReach(value: number, current: number) {
  const reach = Math.abs(current) * 0.2;
  return Math.min(current + reach, Math.max(current - reach, value));
}

// Why the new weights may not replace the ones in use, or null when they may: their mistake score must be no higher than
// the current weights'. A check with nothing to compare (no pairs) can't vouch for them, so it fails.
export function whyNotBetter(newMistakes: number, currentMistakes: number): string | null {
  if (!Number.isFinite(newMistakes) || !Number.isFinite(currentMistakes)) return "nothing to compare on";
  return newMistakes > currentMistakes
    ? `${newMistakes.toFixed(4)} mistakes against ${currentMistakes.toFixed(4)} with the weights in use`
    : null;
}

// ---- Learning

interface Pair {
  good: number; // a GOOD job's place in signals
  other: number; // a BAD job's place in signals
  weight: number;
}

const dotProduct = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i]!, 0);

// Learns a starting point and weights: a first guess from each label on its own (fitChanceOfGood), nudged to put as few
// labelled pairs in the wrong order as possible (a GOOD job falling out of Yours counts double), held near the first guess
// by weightRestraint and with sign-limited weights kept on their side. Then one scale and the starting point are refitted
// so evidence totals are sized as chances, which decides how many jobs reach Yours's cutoff. sharpness: how far below the
// other job's evidence a GOOD job's must be to count a whole mistake (smaller is sharper). yoursSize: how many jobs Yours holds.
export function learnWeights(
  people: Person[],
  { weightRestraint, sharpness, yoursSize }: { weightRestraint: number; sharpness: number; yoursSize: number },
): Pick<MatchFormula, "startingPoint" | "weights"> {
  const allSignals = people.flatMap((person) => person.signals);
  const { average, spread } = averageAndSpread(allSignals);
  const rescaledPeople = people.map((person) => ({
    rescaled: person.signals.map((row) => Float64Array.from(row, (v, j) => (v - average[j]!) / spread[j]!)),
    pairs: pairsToOrder(person),
  }));
  const signLimits = FEATURES.map((feature) => SIGN_LIMITS[feature] ?? null);

  // The first guess, each example's weight scaled so they average 1.
  const examples = buildTrainingExamples(people, (person, job) => person.signals[job]!);
  const averageWeight = examples.reduce((sum, e) => sum + e.weight, 0) / examples.length;
  const firstFit = fitChanceOfGood(
    examples.map((e) => ({ ...e, weight: e.weight / averageWeight })),
    FIRST_GUESS_RESTRAINT,
  );
  const firstGuess = firstFit.weights.map((w, j) => w * spread[j]!);

  // The smoothed mistakes of these (rescaled) weights and their slope: each pair adds squashToChance of the other job's
  // evidence lead over the GOOD one / sharpness, doubled as the GOOD job slips out of Yours, each person counting equally;
  // plus weightRestraint times each weight's squared distance from the first guess, and a push back on a wrong sign.
  const nudged = nudgeWeightsTowardsWhatUsersDid((weights) => {
    const width = weights.length;
    const slope = new Array<number>(width).fill(0);
    let value = 0;
    let peopleWithPairs = 0;
    for (const person of rescaledPeople) {
      if (person.pairs.length === 0) continue;
      peopleWithPairs++;
      const evidence = new Float64Array(person.rescaled.length);
      person.rescaled.forEach((row, i) => {
        let total = 0;
        for (let j = 0; j < width; j++) total += row[j]! * weights[j]!;
        evidence[i] = total;
      });
      // The evidence just below Yours (the yoursSize + 1th highest) and which job has it; -Infinity when every job fits.
      let belowYours = { value: -Infinity, job: -1 };
      if (evidence.length > yoursSize) {
        const jobsByEvidence = Array.from(evidence.keys());
        // Partial sort (quickselect): enough to find the job with exactly yoursSize jobs above it.
        let low = 0;
        let high = jobsByEvidence.length - 1;
        while (low < high) {
          const pivot = evidence[jobsByEvidence[(low + high) >> 1]!]!;
          let i = low;
          let j = high;
          while (i <= j) {
            while (evidence[jobsByEvidence[i]!]! > pivot) i++;
            while (evidence[jobsByEvidence[j]!]! < pivot) j--;
            if (i <= j) {
              [jobsByEvidence[i], jobsByEvidence[j]] = [jobsByEvidence[j]!, jobsByEvidence[i]!];
              i++;
              j--;
            }
          }
          if (yoursSize <= j) high = j;
          else if (yoursSize >= i) low = i;
          else break;
        }
        const job = jobsByEvidence[yoursSize]!;
        belowYours = { value: evidence[job]!, job };
      }
      for (const { good, other, weight } of person.pairs) {
        const goodEvidence = evidence[good]!;
        const wrongOrder = squashToChance((evidence[other]! - goodEvidence) / sharpness);
        const offTheList = belowYours.job === -1 ? 0 : squashToChance((belowYours.value - goodEvidence) / sharpness);
        value += weight * wrongOrder * (1 + offTheList);
        const wrongOrderChange = (weight * (1 + offTheList) * wrongOrder * (1 - wrongOrder)) / sharpness;
        const offTheListChange = (weight * wrongOrder * offTheList * (1 - offTheList)) / sharpness;
        const goodSignals = person.rescaled[good]!;
        const otherSignals = person.rescaled[other]!;
        const belowSignals = belowYours.job === -1 ? goodSignals : person.rescaled[belowYours.job]!;
        for (let j = 0; j < width; j++)
          slope[j]! += wrongOrderChange * (otherSignals[j]! - goodSignals[j]!) + offTheListChange * (belowSignals[j]! - goodSignals[j]!);
      }
    }
    const peopleCounted = Math.max(peopleWithPairs, 1);
    value /= peopleCounted;
    for (let j = 0; j < width; j++) {
      slope[j] = slope[j]! / peopleCounted + 2 * weightRestraint * (weights[j]! - firstGuess[j]!);
      value += weightRestraint * (weights[j]! - firstGuess[j]!) ** 2;
      const wrongSide =
        signLimits[j] === "positive" ? Math.min(0, weights[j]!) : signLimits[j] === "negative" ? Math.max(0, weights[j]!) : 0;
      value += SIGN_PUSH_BACK * wrongSide ** 2;
      slope[j]! += 2 * SIGN_PUSH_BACK * wrongSide;
    }
    return { value, slope };
  }, firstGuess);
  const direction = nudged.map((w, j) => w / spread[j]!);

  // Size: one number scales every weight and the starting point is refitted, so the evidence's size gives a fair chance.
  const scaleFit = fitChanceOfGood(
    buildTrainingExamples(people, (person, job) => [dotProduct(person.signals[job]!, direction)]),
    CHANCE_FIT_RESTRAINT,
  );
  const scale = scaleFit.weights[0]!;
  const weights = Object.fromEntries(FEATURES.map((feature, j) => [feature, direction[j]! * scale])) as Record<Feature, number>;
  return keepSigns({ startingPoint: scaleFit.startingPoint, weights });
}

// The labelled jobs as examples for fitChanceOfGood, on the signals signalsOf gives.
function buildTrainingExamples(people: Person[], signalsOf: (person: Person, job: number) => number[]) {
  return people.flatMap((person) =>
    person.labelled.map(({ job, label, weight }) => ({
      signals: signalsOf(person, job),
      good: label === "GOOD" ? (1 as const) : (0 as const),
      weight,
    })),
  );
}

// Weighted logistic regression (GOOD 1, BAD 0) by Newton's method, on signals rescaled so the restraint holds every
// weight back alike (the starting point isn't held back). Returns the starting point and weights on the signals as they are.
export function fitChanceOfGood(
  examples: { signals: number[]; good: 0 | 1; weight: number }[],
  restraint: number,
): { startingPoint: number; weights: number[] } {
  const { average, spread } = averageAndSpread(examples.map((e) => e.signals));
  const rows = examples.map((e) => [1, ...e.signals.map((v, j) => (v - average[j]!) / spread[j]!)]);
  const size = average.length + 1;
  const holdBack = Array.from({ length: size }, (_, j) => (j === 0 ? 0 : restraint));
  const fitted = new Array<number>(size).fill(0);
  for (let step = 0; step < 100; step++) {
    const slope = fitted.map((b, j) => holdBack[j]! * b);
    const curve = Array.from({ length: size }, (_, j) => Array.from({ length: size }, (_, k) => (j === k ? holdBack[j]! : 0)));
    examples.forEach((example, i) => {
      const row = rows[i]!;
      const chance = squashToChance(dotProduct(row, fitted));
      const miss = example.weight * (chance - example.good);
      const certainty = example.weight * chance * (1 - chance);
      for (let j = 0; j < size; j++) {
        slope[j]! += miss * row[j]!;
        for (let k = 0; k <= j; k++) curve[j]![k]! += certainty * row[j]! * row[k]!;
      }
    });
    for (let j = 0; j < size; j++) for (let k = j + 1; k < size; k++) curve[j]![k] = curve[k]![j]!;
    // The change solves curve · change = slope (Gaussian elimination, largest pivot first).
    const augmented = curve.map((row, i) => [...row, slope[i]!]);
    for (let col = 0; col < size; col++) {
      let pivot = col;
      for (let row = col + 1; row < size; row++) if (Math.abs(augmented[row]![col]!) > Math.abs(augmented[pivot]![col]!)) pivot = row;
      if (Math.abs(augmented[pivot]![col]!) < 1e-300) throw new Error("can't solve: give a restraint above 0");
      [augmented[col], augmented[pivot]] = [augmented[pivot]!, augmented[col]!];
      for (let row = col + 1; row < size; row++) {
        const factor = augmented[row]![col]! / augmented[col]![col]!;
        for (let k = col; k <= size; k++) augmented[row]![k]! -= factor * augmented[col]![k]!;
      }
    }
    const change = new Array<number>(size).fill(0);
    for (let row = size - 1; row >= 0; row--) {
      let sum = augmented[row]![size]!;
      for (let k = row + 1; k < size; k++) sum -= augmented[row]![k]! * change[k]!;
      change[row] = sum / augmented[row]![row]!;
    }
    change.forEach((c, j) => (fitted[j]! -= c));
    if (Math.max(...change.map(Math.abs)) < 1e-10) break;
  }
  const weights = fitted.slice(1).map((b, j) => b / spread[j]!);
  return { startingPoint: fitted[0]! - weights.reduce((sum, w, j) => sum + w * average[j]!, 0), weights };
}

// Minimises f from start by L-BFGS (the last 10 steps remembered) with a line search, until every slope is nearly flat,
// a step barely helps, or after 300 steps.
export function nudgeWeightsTowardsWhatUsersDid(
  measure: (weights: number[]) => { value: number; slope: number[] },
  start: number[],
): number[] {
  let weights = [...start];
  let { value, slope } = measure(weights);
  const history: { moved: number[]; slopeChange: number[]; scale: number }[] = [];
  for (let step = 0; step < 300; step++) {
    if (Math.max(...slope.map(Math.abs)) < 1e-5) break;
    // The direction of the next nudge: downhill, bent by how the slope changed over the remembered nudges.
    const q = [...slope];
    const amounts: number[] = [];
    for (let k = history.length - 1; k >= 0; k--) {
      const { moved, slopeChange, scale } = history[k]!;
      const amount = scale * dotProduct(moved, q);
      amounts[k] = amount;
      for (let i = 0; i < q.length; i++) q[i]! -= amount * slopeChange[i]!;
    }
    const lastNudge = history.at(-1);
    const stepScale = lastNudge
      ? dotProduct(lastNudge.moved, lastNudge.slopeChange) / dotProduct(lastNudge.slopeChange, lastNudge.slopeChange)
      : 1 / Math.max(1, Math.sqrt(dotProduct(slope, slope)));
    for (let i = 0; i < q.length; i++) q[i]! *= stepScale;
    for (let k = 0; k < history.length; k++) {
      const { moved, slopeChange, scale } = history[k]!;
      const back = scale * dotProduct(slopeChange, q);
      for (let i = 0; i < q.length; i++) q[i]! += moved[i]! * (amounts[k]! - back);
    }
    let direction = q.map((v) => -v);
    let downhill = dotProduct(slope, direction);
    if (!(downhill < 0)) {
      // The remembered nudges point uphill: forget them and go straight downhill.
      history.length = 0;
      direction = slope.map((v) => -v);
      downhill = dotProduct(slope, direction);
    }
    // Lengthened while the slope is still steep, halved after overshooting, until one lowers f enough; none may.
    let tooShort = 0;
    let tooLong = Infinity;
    let length = 1;
    let next: { weights: number[]; value: number; slope: number[] } | null = null;
    for (let tries = 0; tries < 50; tries++) {
      const candidate = weights.map((v, i) => v + length * direction[i]!);
      const result = measure(candidate);
      if (!(result.value <= value + 1e-4 * length * downhill && Number.isFinite(result.value))) tooLong = length;
      else {
        next = { weights: candidate, ...result };
        if (dotProduct(result.slope, direction) >= 0.9 * downhill) break;
        tooShort = length; // still steeply downhill: a longer step would do better
      }
      length = tooLong === Infinity ? 2 * tooShort : (tooShort + tooLong) / 2;
    }
    if (!next) break;
    const moved = next.weights.map((v, i) => v - weights[i]!);
    const slopeChange = next.slope.map((v, i) => v - slope[i]!);
    const curvature = dotProduct(moved, slopeChange);
    if (curvature > 1e-12) {
      history.push({ moved, slopeChange, scale: 1 / curvature });
      if (history.length > 10) history.shift();
    }
    const improvement = value - next.value;
    weights = next.weights;
    value = next.value;
    slope = next.slope;
    if (improvement <= 2.2e-9 * Math.max(Math.abs(value), Math.abs(value + improvement), 1)) break;
  }
  return weights;
}

// Signals rescaled so each has an average of 0 and a typical spread of 1 over every job, so weights on signals of
// different sizes (a 0-or-1 flag, a similarity near 0.8) can be held back alike.
function averageAndSpread(rows: number[][]): { average: number[]; spread: number[] } {
  const width = rows[0]!.length;
  const average = Array.from({ length: width }, (_, j) => rows.reduce((sum, row) => sum + row[j]!, 0) / rows.length);
  const spread = average.map((mean, j) => Math.sqrt(rows.reduce((sum, row) => sum + (row[j]! - mean) ** 2, 0) / rows.length) || 1);
  return { average, spread };
}

// Every GOOD-BAD pair of one person's labelled jobs. They count 1 in all for the person (as mistakeScore counts them),
// shared out by the two jobs' own weights.
export function pairsToOrder(person: Person): Pair[] {
  const goods = person.labelled.filter((item) => item.label === "GOOD");
  const bads = person.labelled.filter((item) => item.label === "BAD");
  const pairs = goods.flatMap((good) => bads.map((bad) => ({ good: good.job, other: bad.job, weight: good.weight * bad.weight })));
  const total = pairs.reduce((sum, pair) => sum + pair.weight, 0);
  return total > 0 ? pairs.map((pair) => ({ ...pair, weight: pair.weight / total })) : [];
}

export function keepSigns<T extends Pick<MatchFormula, "weights">>(model: T): T {
  const weights = { ...model.weights };
  for (const [feature, sign] of Object.entries(SIGN_LIMITS) as [Feature, "positive" | "negative"][]) {
    if (sign === "positive") weights[feature] = Math.max(SMALLEST_LIMITED_WEIGHT, weights[feature]);
    else weights[feature] = Math.min(-SMALLEST_LIMITED_WEIGHT, weights[feature]);
  }
  return { ...model, weights };
}

// The logistic function: evidence as a chance between 0 and 1. Clamped to ±50, past which it's 0 or 1 anyway.
function squashToChance(evidence: number): number {
  const clamped = Math.max(-50, Math.min(50, evidence));
  return 1 / (1 + Math.exp(-clamped));
}
