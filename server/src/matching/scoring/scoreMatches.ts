import { loadProfileForScoring } from "../../../../database/queries/profiles.js";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import type { ConfirmedProfile, ResumeProfile } from "../profile/profileSchemas.js";
import { loadResumeProfile } from "../profile/parsing/loadParsedResume.js";
import { DATABASE_CONNECTIONS, databasePool, queryInParallel } from "../../../../database/client.js";
import { personGrade, personStage, type PersonStage } from "../profile/personStageAndGrade.js";
import type { MatchFormula } from "./matchFormula.js";
import { modelInUse } from "./modelInUse.js";
import { profileDetails, profileHash, profileText } from "../ai/embedding/profileText.js";
import { scoreAndSave, scoreChanged, scoringKey, type Role, type ScoredState, type ScoringArgs, type ScoringStats } from "./scoringSql.js";

interface ScoringInputs {
  roles: Role[];
  grade: number;
  stage: PersonStage;
  useProfile: boolean;
  staleProfile: boolean; // its embedding is of text the profile no longer has (a resume parsed since they confirmed)
}

const saveScoredState = (userId: string, state: ScoredState | null) =>
  databasePool().query("update profiles set scored_state = $2 where id = $1", [userId, state]);

const formatSimilarity = (value: number | null) => (value === null ? "none" : value.toFixed(3));

// Scores every open job for the user and saves their matches (scoringSql.ts), or null without a confirmed profile. SQL
// only, no AI call: confirming the profile embedded what it compares (embedConfirmedProfile.ts). An incremental run (a
// stale user opening the app) with the last full run's inputs and model grades only the jobs changed since.
export async function scoreMatches(userId: string, incremental = false): Promise<ScoringStats | null> {
  const [savedProfile, parsedResume] = await Promise.all([loadProfileForScoring(userId), loadResumeProfile(userId)]);
  const inputs = scoringInputs(savedProfile, parsedResume, new Date());
  if (!inputs) return null;
  if (inputs.staleProfile) console.log(`user ${userId}: their profile's embedding is of the profile they last confirmed`);

  // Read once a run, so every job in it is graded by one model version.
  const args = scoringArgs(userId, inputs, (await modelInUse()).formula);
  const db = { queryAll: queryInParallel, query: (text: string, values: unknown[]) => databasePool().query(text, values) };
  const state = incremental
    ? ((await databasePool().query<{ s: ScoredState | null }>("select scored_state as s from profiles where id = $1", [userId])).rows[0]
        ?.s ?? null)
    : null;
  if (state && state.key === scoringKey(args)) {
    const stats = await scoreChanged(db, args, state);
    await saveScoredState(userId, { ...state, at: stats.at });
    return stats;
  }
  await saveScoredState(userId, null); // a run that fails part way leaves no state to build on
  // One save fewer than the statement's connections at once, so another run can still score.
  const stats = await scoreAndSave(db, args, DATABASE_CONNECTIONS - 1);
  await saveScoredState(userId, { key: scoringKey(args), at: stats.at, resumeMean: stats.resumeMean, resumeSd: stats.resumeSd });
  const best = inputs.roles.map((role, i) => `"${role.title}" best ${formatSimilarity(stats.best[i])}`).join(", ");
  console.log(
    `user ${userId}: ${stats.yours} in Yours (${stats.overCutoff} at the cutoff or more), ${stats.applied} applied to; ` +
      `${stats.saved} saved, ${stats.removed} removed; ${best}; ${stats.ads} ads, resume similarity mean ` +
      `${formatSimilarity(stats.resumeMean)} sd ${formatSimilarity(stats.resumeSd)}`,
  );
  return stats;
}

export function scoringInputs(savedProfile: unknown, parsedResume: ResumeProfile | null, now: Date): ScoringInputs | null {
  const profile = savedProfile as (ConfirmedProfile & { role_summaries: (string | null)[]; profile_hash: string | null }) | null;
  if (!profile?.level || profile.wanted_roles.length === 0) return null;
  const details = profileDetails(profile, parsedResume);
  const savedProfileHash = profile.profile_hash;
  // The roles normalised, without blanks or repeats, each with its first wording's summary (role_summaries[i] is
  // wanted_roles[i]'s).
  const summaryOf = new Map<string, string | null>();
  profile.wanted_roles.forEach((role, i) => {
    const title = normaliseTitle(role);
    if (title && !summaryOf.has(title)) summaryOf.set(title, profile.role_summaries[i] ?? null);
  });
  return {
    roles: [...summaryOf].map(([title, summary]) => ({ title, summary })),
    grade: personGrade(details.level, details.years_experience),
    stage: personStage(details.education, now, details.level),
    useProfile: savedProfileHash !== null,
    staleProfile: savedProfileHash !== null && savedProfileHash !== profileHash(profileText(details)),
  };
}

export function scoringArgs(userId: string, inputs: ScoringInputs, formula: MatchFormula): ScoringArgs {
  const { roles, grade, stage, useProfile } = inputs;
  return {
    userId,
    roles,
    useProfile,
    grade,
    stage,
    formula,
  };
}
