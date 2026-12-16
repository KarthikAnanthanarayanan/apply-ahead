// What a score reads, each worked out per job by matchingSql.ts: fit only, never the job's place, pay, date or company.
export const FEATURES = ["roleMatch", "resumeFitVsYourAverage", "titleMatch", "notYourLevel"] as const;
export type Feature = (typeof FEATURES)[number];

// The match model in code. A newer version saved in match_models replaces its startingPoint and weights (modelInUse.ts).
// A job's evidence total is startingPoint plus each feature times its weight; its score is SCORE_CURVE at that total.
// Yours is every job not applied to scoring cutoff or more, topped up with the next best to minYours.
export const MODEL = {
  version: 11,
  trained: "2026-12-07",
  startingPoint: -38.065,
  weights: { roleMatch: 31.6814, resumeFitVsYourAverage: 0.5725, titleMatch: 6.9556, notYourLevel: -3 } satisfies Record<Feature, number>,
  minYours: 250,
  cutoff: 30,
  learnedWith: { weightRestraint: 0.001, sharpness: 0.25 },
};
export type Model = typeof MODEL;

// Evidence total -> score: a monotone cubic spline through these [evidence total, score, slope] points, 0 below the first
// and 100 above the last.
export const SCORE_CURVE = [
  [-7.1, 0, 4.3],
  [-3.64, 15, 5.9],
  [-1.82, 30, 13.1],
  [-0.41, 70, 18.5],
  [0.66, 85, 9],
  [2.21, 95, 4.8],
  [3.5, 100, 3.9],
] as const;

// Each piece of SCORE_CURVE as score = a + b·t + c·t² + d·t³, t the evidence total past `from`. matchScore and the
// matching SQL both read these.
export const SCORE_PIECES = SCORE_CURVE.slice(1).map(([x1, y1, m1], i) => {
  const [x0, y0, m0] = SCORE_CURVE[i]!;
  const h = x1 - x0;
  const slope = (y1 - y0) / h;
  return { from: x0, a: y0, b: m0, c: (3 * slope - 2 * m0 - m1) / h, d: (m0 + m1 - 2 * slope) / (h * h) };
});

// The evidence total the matching SQL works out, for retraining to score weights not yet saved.
export function evidenceTotal(model: Pick<Model, "startingPoint" | "weights">, features: Record<Feature, number>): number {
  let total = model.startingPoint;
  for (const feature of FEATURES) total += model.weights[feature] * features[feature];
  return total;
}

// The rounded score the matching SQL gives an evidence total, for retraining: -20 -> 0, -1.82 -> 30, 20 -> 100.
export function matchScore(evidence: number): number {
  const last = SCORE_CURVE.at(-1)!;
  if (evidence <= SCORE_CURVE[0][0]) return SCORE_CURVE[0][1];
  if (evidence >= last[0]) return last[1];
  const { from, a, b, c, d } = SCORE_PIECES.findLast((piece) => evidence >= piece.from)!;
  const t = evidence - from;
  return Math.round(a + t * (b + t * (c + t * d)));
}
