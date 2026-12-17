import { loadUnembeddedRoleSummaries, saveRoleSummaryEmbeddings } from "../../../../../database/queries/matching/profile/profiles.js";
import { normaliseTitle } from "../../../../../database/queries/matching/ai/embedding/shared/titles.js";
import { personGrade } from "../../../profile/helpers/personStageAndGrade.js";
import type { ConfirmedProfile } from "../../../profile/helpers/profileSchemas.js";
import { embedContent } from "../shared/embedWithGemini.js";
import { GRADE_WORDS, similarityText, summaryText } from "../shared/summaryText.js";

// ["Software Engineer Intern"] at entry -> ["Role: software engineer. Level: entry."]
export function roleSummaries(profile: ConfirmedProfile): string[] {
  const grade = GRADE_WORDS[personGrade(profile.level, profile.years_experience)];
  return profile.wanted_roles.map((role) => summaryText(normaliseTitle(role), grade));
}

// Embeds the summaries role_summaries doesn't have yet.
export async function embedRoleSummaries(summaries: string[]): Promise<void> {
  const rows = await loadUnembeddedRoleSummaries(summaries); // tells us which summaries are new

  if (rows.length === 0) return; // if no new summaries, then exit

  // sent: ["task: sentence similarity | query: Role: data analyst. Level: entry."]
  const vectors = await embedContent(rows.map((row) => similarityText(row.summary)));

  await saveRoleSummaryEmbeddings(rows.map((row, i) => ({ summary: row.summary, embedding: JSON.stringify(vectors[i]!.slice(0, 128)) }))); // halfvec(128): the first dimensions rank as the whole does
}
