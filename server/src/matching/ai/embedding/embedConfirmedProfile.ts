import { normaliseTitle } from "../../../../../database/queries/titles.js";
import { embedNew, embedTitles, queryText, toVector } from "./embedAndSave.js";
import { embedContent } from "./embedWithGemini.js";
import { databasePool } from "../../../../../database/client.js";
import { personGrade } from "../../profile/helpers/personStageAndGrade.js";
import type { ConfirmedProfile } from "../../profile/helpers/profileSchemas.js";
import { profileText } from "./profileText.js";
import { GRADE_WORDS, summaryText } from "./summaryText.js";
import { baseTitle } from "../../../jobBoards/ingest/parse/levelAndPay.js";

// Embeds the confirmed profile's
// 1. role summaries: ("software engineer intern", "entry") -> [0.0213, -0.1187, 0.0452, ...]
// 2. role titles: ("software engineer") -> [0.0871, 0.0034, -0.0629, ...]
// 3. profile text: { level: "entry", education: [...], skills: ["TypeScript", "Go", ...], experience: [...], projects: [...] } -> [-0.0145, 0.0732, 0.0218, ...]
export async function embedConfirmedProfile(userId: string, profile: ConfirmedProfile, hash: string): Promise<void> {
  const grade = personGrade(profile.level, profile.years_experience); // ("entry", 0.5) -> 1
  const summaries = profile.wanted_roles.map((role) => summaryText(normaliseTitle(role), GRADE_WORDS[grade])); // ["Software Engineer Intern", "Data Analyst Intern"] -> ["software engineer intern: entry level, ...", "data analyst intern: entry level, ..."]
  const titles = profile.wanted_roles.map((role) => baseTitle(normaliseTitle(role))); // ["Software Engineer Intern", "Data Analyst Intern"] -> ["software engineer", "data analyst"]

  await Promise.all([
    embedNew(summaries, "role_summaries", "summary", "role summaries", null), // saves each new summary's embedding and throws on a failure
    embedTitles(titles), // saves each new title's embedding and throws on a failure
    embedProfile(userId, profileText(profile)), // saves the profile's embedding and throws on a failure for PGBOSS
  ]);

  // Only once all three succeeded: the roles' summaries and the hash that marks this profile as embedded.
  await databasePool().query("update profiles set role_summaries = $2::text[], profile_hash = $3 where id = $1", [userId, summaries, hash]);
}

async function embedProfile(userId: string, text: string): Promise<void> {
  const [vector] = await embedContent([queryText(text)]);
  await databasePool().query("update profiles set profile_embedding = $2 where id = $1", [userId, toVector(vector!)]);
}
