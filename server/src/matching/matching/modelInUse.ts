import { supabase } from "../../../../database/client.js";
import { FEATURES, type Feature, type Model } from "./matchFormula.js";

// struct tags lowk
const WEIGHT_COLUMNS = {
  roleMatch: "role_match",
  resumeFitVsYourAverage: "resume_fit_vs_your_average",
  titleMatch: "title_match",
  notYourLevel: "not_your_level",
} as const satisfies Record<Feature, string>;

// The newest match model: its version, when it was trained, and its weights
export async function modelInUse(): Promise<Model & { version: number; trainedAt: Date }> {
  const { data, error } = await supabase
    .from("match_models")
    .select(`version, trained_at, starting_point, ${Object.values(WEIGHT_COLUMNS).join(", ")}`)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle<{ version: number; trained_at: string; starting_point: number } & Record<(typeof WEIGHT_COLUMNS)[Feature], number>>();
  if (error) throw new Error(`Reading the match model failed: ${error.message}`);
  if (!data) throw new Error("no match model saved");
  const weights = Object.fromEntries(FEATURES.map((feature) => [feature, data[WEIGHT_COLUMNS[feature]]])) as Model["weights"];
  return { version: data.version, trainedAt: new Date(data.trained_at), startingPoint: data.starting_point, weights };
}
