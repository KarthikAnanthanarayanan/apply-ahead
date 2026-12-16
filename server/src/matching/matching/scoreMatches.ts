import { scoreAndSave } from "./matchingSql.js";
import { loadProfileForMatching, saveScoredAt } from "../../../../database/queries/profiles.js";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import { baseTitle } from "../../jobBoards/ingest/parse/levelAndPay.js";
import { personGrade, personStage } from "../profile/helpers/personStageAndGrade.js";
import type { Model } from "./matchFormula.js";
import { modelInUse } from "./modelInUse.js";

// Scores all the jobs that aren't scored for that user
export async function scoreMatches(userId: string) {
  const args = matchingArgs(userId, await loadProfileForMatching(userId), await modelInUse(), new Date());
  if (!args) return null;
  await saveScoredAt(userId, null); // a run that fails part way leaves the user stale, to be scored again
  const at = await scoreAndSave(args);
  await saveScoredAt(userId, at);
  return at;
}

//
export function matchingArgs(userId: string, profile: Awaited<ReturnType<typeof loadProfileForMatching>>, model: Model, now: Date) {
  if (!profile?.level || profile.wanted_roles.length === 0) return null;
  const summaryOf = new Map<string, string | null>();
  profile.wanted_roles.forEach((role, i) => {
    const title = normaliseTitle(role);
    if (title && !summaryOf.has(title)) summaryOf.set(title, profile.role_summaries[i] ?? null);
  });
  const summaries = [...summaryOf.values()];
  const useProfile = profile.profile_hash !== null;
  if (!useProfile && summaries.every((summary) => summary === null)) return null;
  const titles = [...summaryOf.keys()].map(baseTitle);
  const [grade, stage] = [personGrade(profile.level, profile.years_experience), personStage(profile.education, now, profile.level)];
  return { userId, summaries, titles, useProfile, grade, stage, model };
}
