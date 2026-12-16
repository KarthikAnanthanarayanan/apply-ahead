import { scoreJobs } from "./matchingSql.js";
import { loadProfileForMatching, saveScoredAt } from "../../../../database/queries/profiles.js";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import { baseTitle } from "../../jobBoards/ingest/parse/levelAndPay.js";
import { personGrade, personStage } from "../profile/helpers/personStageAndGrade.js";
import type { Model } from "./matchFormula.js";
import { modelInUse } from "./modelInUse.js";

// Scores all the jobs that aren't scored for that user
export async function scoreMatches(userId: string) {
  const params = matchingArgs(userId, await loadProfileForMatching(userId), await modelInUse(), new Date());
  if (!params) return null;
  await saveScoredAt(userId, null); // a run that fails part way leaves the user stale, to be scored again
  const at = await scoreJobs(params);
  await saveScoredAt(userId, at);
  return at;
}

// Validate model and user profile AND conversion
// in:
//   userId:  "a1b2…"
//   profile: {
//     level: "entry", years_experience: 0.5,
//     wanted_roles:   ["Data Analyst", " data analyst ", "Software Engineer Intern"],
//     role_summaries: ["Role: data analyst. Level: entry.", "Role: data analyst. Level: entry.", null],
//     profile_hash: "3f9a…",
//     education: [{ qualification: "Bachelor of IT", institution: "UTS", graduation_year: 2029, completed: false }],
//   }
//   model:   { startingPoint: -38.065, weights: { roleMatch: 31.68, resumeFitVsYourAverage: 0.57, titleMatch: 6.96, notYourLevel: -3 } }
//   now:     2026-12-16
//
// out: the matching SQL's parameters
//   [
//     "a1b2…",                                            // $1 userId
//     1,                                                  // $2 grade
//     "early",                                            // $3 stage
//     -38.065, 31.68, 0.57, 6.96, -3,                     // $4-$8 startingPoint, roleMatch, resumeFitVsYourAverage, titleMatch, notYourLevel
//     ["Role: data analyst. Level: entry.", null],        // $9 summaries
//     ["data analyst", "software engineer"],              // $10 titles
//   ]
//
// or null: no profile, no level, no wanted roles, or nothing embedded yet
export function matchingArgs(userId: string, profile: Awaited<ReturnType<typeof loadProfileForMatching>>, model: Model, now: Date) {
  if (!profile?.level || profile.wanted_roles.length === 0 || profile.profile_hash === null) return null;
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
    model.startingPoint, // $4
    model.weights.roleMatch, // $5
    model.weights.resumeFitVsYourAverage, // $6
    model.weights.titleMatch, // $7
    model.weights.notYourLevel, // $8
    summaries, // $9
    titles, // $10
  ];
}
