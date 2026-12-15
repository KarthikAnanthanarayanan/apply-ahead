// RULE: a score is about how well the job fits the user, and nothing else: never the job's location, work mode, job
// type, pay, posting date, company or logo (the user filters on those). Every signal is in FEATURES, and the nightly
// recalibration only reweights them (modelInUse.ts takes a saved model only with a weight for exactly these).
//
// Matching (matchingSql.ts: SQL, no AI call) works out each open job's signals for the user. Its evidence total is the
// starting point plus each signal times its weight, and its score is that total read off SCORE_CURVE. The signals:
//   roleMatch     cosine similarity of the job's summary (jobSummaryText) and the nearest of the user's role summaries
//   titleMatch    the same for its title and the nearest of the user's roles (baseTitle), without level
//   resumeFitVsYourAverage  standard deviations its ad's similarity to the resume is above the mean over every ad; 0
//                 when it has no ad
//   notYourLevel  1 when it's two or more grades from the user (matchingSql.ts: JOB_GRADES; personGrade), or its stage doesn't
//                 suit theirs (personStage): a student and it's neither internship nor graduate program, an internship
//                 and they aren't studying, or a graduate program and they're early in study or grade 2 or more
// Yours is every job not applied to scoring cutoff or more, topped up with the next best to minYours.
export const FEATURES = ["roleMatch", "resumeFitVsYourAverage", "titleMatch", "notYourLevel"] as const;
export type Feature = (typeof FEATURES)[number];
export type Weights = Record<Feature, number>;

// The model as trained from labelled jobs; the nightly recalibration saves newer versions in match_models (modelInUse.ts).
// v8 (2026-12-06): v7 without its location signals, plus titleMatch. No one-grade-up signal: it put a senior dentist's
//   job below unrelated ones for a dentist. Mistake score 0.34 on 17 held-out people (v7 0.36).
// v10 (2026-12-07): every level and stage signal folded into notYourLevel. Refitting did worse (0.376), so v8's other
//   weights stay and notYourLevel's is the best of -1.5 to -3.5: -3 (0.343).
// v11 (2026-12-07): levelUnknown (+1.1232) dropped at the user's request, its weight moved into the starting point
//   (0.375; keeping the starting point made 0.423).
export const MODEL = {
  version: 11,
  trained: "2026-12-07",
  startingPoint: -38.065,
  weights: {
    roleMatch: 31.6814,
    resumeFitVsYourAverage: 0.5725,
    titleMatch: 6.9556,
    notYourLevel: -3,
  } satisfies Weights,
  learnedWith: { weightRestraint: 0.001, sharpness: 0.25 },
};

// Evidence total -> score: a monotone cubic spline through [evidence total, score, slope there] (only climbs, at most
// about 35 points per unit), 0 below the first point and 100 above the last. Fitted so BAD labelled jobs mostly score
// under 30, OKAY 30 to 70 and GOOD 70 or more. The same for every model version: recalibration sizes its weights as
// chances, as these were.
export const SCORE_CURVE: readonly (readonly [number, number, number])[] = [
  [-7.1, 0, 4.3],
  [-3.64, 15, 5.9],
  [-1.82, 30, 13.1],
  [-0.41, 70, 18.5],
  [0.66, 85, 9],
  [2.21, 95, 4.8],
  [3.5, 100, 3.9],
];

// Each piece of SCORE_CURVE as score = a + b·t + c·t² + d·t³, t the evidence total past its start (matchScore and the
// matching SQL).
export const SCORE_PIECES = SCORE_CURVE.slice(1).map(([x1, y1, m1], i) => {
  const [x0, y0, m0] = SCORE_CURVE[i]!;
  const h = x1 - x0;
  const slope = (y1 - y0) / h;
  return { from: x0, a: y0, b: m0, c: (3 * slope - 2 * m0 - m1) / h, d: (m0 + m1 - 2 * slope) / (h * h) };
});

export const MATCH_FORMULA = {
  startingPoint: MODEL.startingPoint,
  weights: MODEL.weights as Weights,
  minYours: 250,
  cutoff: 30,
};
export type MatchFormula = typeof MATCH_FORMULA;

export function evidenceTotal(formula: Pick<MatchFormula, "startingPoint" | "weights">, features: Record<Feature, number>): number {
  let total = formula.startingPoint;
  for (const feature of FEATURES) total += formula.weights[feature] * features[feature];
  return total;
}

// SCORE_CURVE's score for an evidence total, rounded, as the matching SQL works it out.
export function matchScore(evidence: number): number {
  const [first, last] = [SCORE_CURVE[0]!, SCORE_CURVE.at(-1)!];
  if (evidence <= first[0]) return first[1];
  if (evidence >= last[0]) return last[1];
  const { from, a, b, c, d } = SCORE_PIECES.findLast((piece) => evidence >= piece.from)!;
  const t = evidence - from;
  return Math.round(a + t * (b + t * (c + t * d)));
}
