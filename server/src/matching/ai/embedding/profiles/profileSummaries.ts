import { databasePool } from "../../../../../../database/client.js";
import { normaliseTitle } from "../../../../../../database/queries/titles.js";
import { personGrade } from "../../../profile/helpers/personStageAndGrade.js";
import type { ConfirmedProfile } from "../../../profile/helpers/profileSchemas.js";
import { embedContent } from "../shared/embedWithGemini.js";
import { GRADE_WORDS, summaryText } from "../shared/summaryText.js";

// ["Software Engineer Intern"] at entry -> ["Role: software engineer. Level: entry."]
export function roleSummaries(profile: ConfirmedProfile): string[] {
  const grade = GRADE_WORDS[personGrade(profile.level, profile.years_experience)];
  return profile.wanted_roles.map((role) => summaryText(normaliseTitle(role), grade));
}

// Embeds the summaries role_summaries doesn't have yet.
export async function embedRoleSummaries(summaries: string[]): Promise<void> {
  const { rows } = await databasePool().query<{ summary: string }>(
    "select distinct summary from unnest($1::text[]) summary where not exists (select 1 from role_summaries r where r.summary = summary.summary)",
    [summaries],
  ); // tells us which summaries are new

  if (rows.length === 0) return; // if no new summaries, then exit

  const missing = rows.map((row) => row.summary); // get the values and put it in an array

  // "data analyst intern: entry level, ..."
  // "task: sentence similarity | query: data analyst intern: entry level, ..."
  const vectors = await embedContent(missing.map((summary) => `task: sentence similarity | query: ${summary}`)); // includes instruction on how to

  await databasePool().query(
    "insert into role_summaries (summary, embedding) select * from unnest($1::text[], $2::halfvec[]) on conflict do nothing",
    [missing, vectors.map((vector) => JSON.stringify(vector.slice(0, 128)))], // halfvec(128): the first dimensions rank as the whole does
  );
}
