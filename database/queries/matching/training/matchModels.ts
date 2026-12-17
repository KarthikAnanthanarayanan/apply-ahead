import { databasePool } from "../../../client.js";
import type { Model } from "../../../../server/matching/matching/matchFormula.js";

// Saves retrained weights as a new match_models version.
export async function saveMatchModel(version: number, trainedAt: Date, model: Model): Promise<void> {
  const { startingPoint, weights } = model;
  await databasePool().query(
    `insert into match_models (version, trained_at, starting_point, role_match, resume_fit_vs_your_average, title_match, not_your_level)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [version, trainedAt, startingPoint, weights.roleMatch, weights.resumeFitVsYourAverage, weights.titleMatch, weights.notYourLevel],
  );
}
