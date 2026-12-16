export const FEATURES = ["roleMatch", "resumeFitVsYourAverage", "titleMatch", "notYourLevel"] as const;
export type Feature = (typeof FEATURES)[number];

// A job's evidence total is startingPoint plus each feature times its weight
export type Model = { startingPoint: number; weights: Record<Feature, number> };

// A job's evidence total and its 0-100 score, as the matching SQL works them out.
export function matchScore(model: Model, features: Record<Feature, number>) {
  let evidence = model.startingPoint;
  for (const feature of FEATURES) evidence += model.weights[feature] * features[feature];
  return { evidence, score: Math.round(100 / (1 + Math.exp(-1.2 * (evidence + 1.1326)))) };
}
