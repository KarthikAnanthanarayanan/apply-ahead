import { isDeepStrictEqual } from "node:util";
import { scoreJobs } from "./matchingSql.js";
import { loadProfileForMatching, saveScoredAt } from "../../../database/queries/matching/profile/profiles.js";
import { normaliseTitle } from "../../../database/queries/matching/ai/embedding/shared/titles.js";
import { baseTitle } from "../../jobBoards/ingest/parse/levelAndPay.js";
import { personGrade, personStage } from "../profile/helpers/personStageAndGrade.js";
import { modelInUse } from "./modelInUse.js";

// Scores all the jobs that aren't scored for that user
export async function scoreMatches(userId: string) {
  const profile = await loadProfileForMatching(userId);
  const features = featureArgs(userId, profile, new Date());
  if (!features) return null;
  const { startingPoint, weights } = await modelInUse();
  await saveScoredAt(userId, null); // a run that fails part way leaves the user stale, to be scored again
  const at = await scoreJobs([
    ...features, // $1-$5
    startingPoint, // $6
    weights.roleMatch, // $7
    weights.resumeFitVsYourAverage, // $8
    weights.titleMatch, // $9
    weights.notYourLevel, // $10
  ]);
  const unchanged = isDeepStrictEqual(await loadProfileForMatching(userId), profile);
  await saveScoredAt(userId, unchanged ? at : null);
  return at;
}

// Validate user profile AND conversion: $1-$5 of both matching and training, which work out a job's features from them
// in:
//   userId:  "a1b2…"
//   profile: {
//     level: "entry", years_experience: 0.5,
//     wanted_roles:   ["Data Analyst", " data analyst ", "Software Engineer Intern"],
//     role_summaries: ["Role: data analyst. Level: entry.", "Role: data analyst. Level: entry.", null],
//     profile_hash: "3f9a…",
//     education: [{ qualification: "Bachelor of IT", institution: "UTS", graduation_year: 2029, completed: false }],
//   }
//   now:     2026-12-16
//
// out:
//   [
//     "a1b2…",                                            // $1 userId
//     1,                                                  // $2 grade
//     "early",                                            // $3 stage
//     ["Role: data analyst. Level: entry.", null],        // $4 summaries
//     ["data analyst", "software engineer"],              // $5 titles
//   ]
//
// or null: no confirmed profile, or nothing embedded yet
export function featureArgs(userId: string, profile: Awaited<ReturnType<typeof loadProfileForMatching>>, now: Date) {
  if (!profile || profile.profile_hash === null) return null;
  const summaryOf = new Map<string, string | null>();
  profile.wanted_roles.forEach((role, i) => {
    const title = normaliseTitle(role);
    if (title && !summaryOf.has(title)) summaryOf.set(title, profile.role_summaries[i] ?? null);
  });
  const summaries = [...summaryOf.values()];
  const titles = [...summaryOf.keys()].map(baseTitle);
  return [
    userId, // $1
    personGrade(profile.level, profile.years_experience), // $2
    personStage(profile.education, now, profile.level), // $3
    summaries, // $4
    titles, // $5
  ];
}
