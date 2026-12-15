import { supabase } from "../../../../database/client.js";
import { FEATURES, MATCH_FORMULA, MODEL, type Feature, type MatchFormula, type Weights } from "./matchFormula.js";

interface ModelInUse {
  version: number;
  trainedAt: Date;
  formula: MatchFormula;
}

// match_models' column for each signal's weight.
export const WEIGHT_COLUMNS = {
  roleMatch: "role_match",
  resumeFitVsYourAverage: "resume_fit_vs_your_average",
  titleMatch: "title_match",
  notYourLevel: "not_your_level",
} as const satisfies Record<Feature, string>;

export type WeightColumn = (typeof WEIGHT_COLUMNS)[Feature];
export type MatchModelRow = { version: number; trained_at: string; starting_point: number } & Record<WeightColumn, number | null>;

export const CODE_MODEL: ModelInUse = {
  version: MODEL.version,
  trainedAt: new Date(`${MODEL.trained}T00:00:00Z`),
  formula: MATCH_FORMULA,
};

// MODEL when it can't be read: supabase-js returns a failed request, network errors included, as error.
export async function modelInUse(): Promise<ModelInUse> {
  const { data, error } = await supabase
    .from("match_models")
    .select(`version, trained_at, starting_point, ${Object.values(WEIGHT_COLUMNS).join(", ")}`)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!error) return modelFrom(data as unknown as MatchModelRow | null);
  console.error(`Reading the match model failed, using version ${MODEL.version}: ${error.message}`);
  return CODE_MODEL;
}

// The model a saved row gives, or MODEL when the row is missing, no newer, or doesn't have a number for every signal
// scored (one added since it was saved).
export function modelFrom(row: MatchModelRow | null): ModelInUse {
  if (!row || row.version <= MODEL.version) return CODE_MODEL;
  const covers = FEATURES.every((feature) => Number.isFinite(row[WEIGHT_COLUMNS[feature]])) && Number.isFinite(row.starting_point);
  if (!covers) {
    console.error(`Match model version ${row.version} doesn't have a weight for every signal scored: using version ${MODEL.version}`);
    return CODE_MODEL;
  }
  const weights = Object.fromEntries(FEATURES.map((feature) => [feature, row[WEIGHT_COLUMNS[feature]]])) as Weights;
  return {
    version: row.version,
    trainedAt: new Date(row.trained_at),
    formula: { ...MATCH_FORMULA, startingPoint: row.starting_point, weights },
  };
}
