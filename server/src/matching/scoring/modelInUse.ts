import { supabase } from "../../../../database/client.js";
import { FEATURES, MATCH_FORMULA, MODEL, type MatchFormula, type Weights } from "./matchFormula.js";

interface ModelInUse {
  version: number;
  trainedAt: Date;
  formula: MatchFormula;
}

export interface MatchModelRow {
  version: number;
  trained_at: string;
  starting_point: number;
  weights: Record<string, number>;
}

export const CODE_MODEL: ModelInUse = {
  version: MODEL.version,
  trainedAt: new Date(`${MODEL.trained}T00:00:00Z`),
  formula: MATCH_FORMULA,
};

// MODEL when it can't be read: supabase-js returns a failed request, network errors included, as error.
export async function modelInUse(): Promise<ModelInUse> {
  const { data, error } = await supabase
    .from("match_models")
    .select("version, trained_at, starting_point, weights")
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!error) return modelFrom(data as MatchModelRow | null);
  console.error(`Reading the match model failed, using version ${MODEL.version}: ${error.message}`);
  return CODE_MODEL;
}

// The model a saved row gives, or MODEL when the row is missing, no newer, or doesn't have a number for exactly the
// signals scored (one added to the code since it was saved, or taken away).
export function modelFrom(row: MatchModelRow | null): ModelInUse {
  if (!row || row.version <= MODEL.version) return CODE_MODEL;
  const names = Object.keys(row.weights);
  const covers =
    names.length === FEATURES.length &&
    FEATURES.every((feature) => Number.isFinite(row.weights[feature])) &&
    Number.isFinite(row.starting_point);
  if (!covers) {
    console.error(
      `Match model version ${row.version} doesn't have a weight for exactly the signals scored: using version ${MODEL.version}`,
    );
    return CODE_MODEL;
  }
  const weights = Object.fromEntries(FEATURES.map((feature) => [feature, row.weights[feature]!])) as Weights;
  return {
    version: row.version,
    trainedAt: new Date(row.trained_at),
    formula: { ...MATCH_FORMULA, startingPoint: row.starting_point, weights },
  };
}
