export const FEATURES = ["roleMatch", "resumeFitVsYourAverage", "titleMatch", "notYourLevel"] as const;
export type Feature = (typeof FEATURES)[number];

// A job's evidence total is startingPoint plus each feature times its weight; its score is matchScore of that total.
export type Model = { startingPoint: number; weights: Record<Feature, number> };

// The evidence total the matching SQL works out, for retraining to score weights not yet saved.
export function evidenceTotal(model: Model, features: Record<Feature, number>): number {
  let total = model.startingPoint;
  for (const feature of FEATURES) total += model.weights[feature] * features[feature];
  return total;
}

// Evidence total -> score, as the matching SQL works it out: a logistic curve, 30 (rounded) from -1.8586 and 70 at about
// -0.43. -20 -> 0, 20 -> 100.
export const matchScore = (evidence: number) => Math.round(100 / (1 + Math.exp(-1.2 * (evidence + 1.1326))));
