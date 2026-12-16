import { supabase } from "../../../../database/client.js";
import { FEATURES, type Feature, type Model } from "./matchFormula.js";

// match_models' column for each feature's weight.
export const WEIGHT_COLUMNS = {
  roleMatch: "role_match",
  resumeFitVsYourAverage: "resume_fit_vs_your_average",
  titleMatch: "title_match",
  notYourLevel: "not_your_level",
} as const satisfies Record<Feature, string>;

// The newest saved match model.
export async function modelInUse(): Promise<Model> {
  const { data, error } = await supabase
    .from("match_models")
    .select(`starting_point, ${Object.values(WEIGHT_COLUMNS).join(", ")}`)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle<Record<string, number>>();
  if (error) throw new Error(`Reading the match model failed: ${error.message}`);
  if (!data) throw new Error("no match model saved");
  const weights = Object.fromEntries(FEATURES.map((feature) => [feature, data[WEIGHT_COLUMNS[feature]]])) as Model["weights"];
  return { startingPoint: data.starting_point!, weights };
}
