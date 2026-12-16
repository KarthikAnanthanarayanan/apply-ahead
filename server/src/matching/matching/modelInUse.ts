import { supabase } from "../../../../database/client.js";
import { FEATURES, MODEL, type Feature, type Model } from "./matchFormula.js";

// match_models' column for each feature's weight.
export const WEIGHT_COLUMNS = {
  roleMatch: "role_match",
  resumeFitVsYourAverage: "resume_fit_vs_your_average",
  titleMatch: "title_match",
  notYourLevel: "not_your_level",
} as const satisfies Record<Feature, string>;

export type MatchModelRow = { version: number; trained_at: string; starting_point: number } & Record<
  (typeof WEIGHT_COLUMNS)[Feature],
  number
>;

// The newest saved model, or MODEL while none newer is saved.
export async function modelInUse(): Promise<Model> {
  const { data, error } = await supabase
    .from("match_models")
    .select(`version, trained_at, starting_point, ${Object.values(WEIGHT_COLUMNS).join(", ")}`)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Reading the match model failed: ${error.message}`);
  return modelFrom(data as unknown as MatchModelRow | null);
}

// MODEL with a newer saved row's version, training time, starting point and weights.
export function modelFrom(row: MatchModelRow | null): Model {
  if (!row || row.version <= MODEL.version) return MODEL;
  const weights = Object.fromEntries(FEATURES.map((feature) => [feature, row[WEIGHT_COLUMNS[feature]]])) as Model["weights"];
  return { ...MODEL, version: row.version, trained: row.trained_at, startingPoint: row.starting_point, weights };
}
