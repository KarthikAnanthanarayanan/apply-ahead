import { normaliseTitle } from "../../../../../database/queries/titles.js";
import { embedNew, embedTitles, queryText, toVector } from "./embedAndSave.js";
import { embedContent } from "./embedWithGemini.js";
import { databasePool } from "../../../../../database/client.js";
import { personGrade } from "../../profile/helpers/personStageAndGrade.js";
import type { ConfirmedProfile } from "../../profile/helpers/profileSchemas.js";
import { profileText } from "./profileText.js";
import { GRADE_WORDS, summaryText } from "./summaryText.js";
import { baseTitle } from "../../../jobBoards/ingest/parse/levelAndPay.js";

// Embeds the confirmed profile's text and the roles' summaries and titles that are new, throwing when any of it fails.
// Only when all are embedded are the summaries, the embedding and the hash saved, together: until then the profile keeps
// its old hash and its roles without summaries, so it counts as unprepared and pg-boss tries again, embedding only what's
// still missing.
export async function embedConfirmedProfile(userId: string, profile: ConfirmedProfile, hash: string): Promise<void> {
  const grade = personGrade(profile.level, profile.years_experience);
  // Each role's summary, in the user's order, at their grade: a role written two ways that normalise alike has one.
  const summaries = profile.wanted_roles.map((role) => summaryText(normaliseTitle(role), GRADE_WORDS[grade]));
  const titles = profile.wanted_roles.map((role) => baseTitle(normaliseTitle(role)));
  const [summaryResult, titleResult, [vector]] = await Promise.all([
    embedNew(summaries, "role_summaries", "summary", "role summaries", null),
    embedTitles(titles),
    embedContent([queryText(profileText(profile))]),
  ]);
  const failed = [...summaryResult.errors, ...titleResult.errors];
  if (summaryResult.quotaReached || titleResult.quotaReached) failed.push("Gemini's daily quota is used up");
  if (failed.length > 0) throw new Error(failed.join("; "));

  await databasePool().query("update profiles set role_summaries = $2::text[], profile_embedding = $3, profile_hash = $4 where id = $1", [
    userId,
    summaries,
    toVector(vector!),
    hash,
  ]);
}
