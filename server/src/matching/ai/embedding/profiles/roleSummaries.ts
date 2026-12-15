import { normaliseTitle } from "../../../../../../database/queries/titles.js";
import { personGrade } from "../../../profile/helpers/personStageAndGrade.js";
import type { ConfirmedProfile } from "../../../profile/helpers/profileSchemas.js";
import { embedIfNew } from "../shared/embedIfNew.js";
import { GRADE_WORDS, summaryText } from "../shared/summaryText.js";

// Each wanted role's summary, in the user's order, at their grade.
export function roleSummaries(profile: ConfirmedProfile): string[] {
  const grade = personGrade(profile.level, profile.years_experience); // ("entry", 0.5) -> 1
  return profile.wanted_roles.map((role) => summaryText(normaliseTitle(role), GRADE_WORDS[grade])); // ["Software Engineer Intern", "Data Analyst Intern"] -> ["software engineer intern: entry level, ...", "data analyst intern: entry level, ..."]
}

// ("software engineer intern", "entry") -> [0.0213, -0.1187, 0.0452, ...], for each summary role_summaries doesn't have yet.
export async function embedSummaryIfNew(summaries: string[]): Promise<number> {
  return embedIfNew(summaries, "role_summaries", "summary", "role summaries", null);
}
