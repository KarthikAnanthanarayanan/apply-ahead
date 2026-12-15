import { loadProfileForMatching } from "../../../../database/queries/profiles.js";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import type { ConfirmedProfile } from "../profile/profileSchemas.js";
import { DATABASE_CONNECTIONS, databasePool, queryInParallel } from "../../../../database/client.js";
import { personGrade, personStage, type PersonStage } from "../profile/personStageAndGrade.js";
import type { MatchFormula } from "./matchFormula.js";
import { modelInUse } from "./modelInUse.js";
import { scoreAndSave, scoreChanged, matchingKey, type Role, type ScoredState, type MatchingArgs, type MatchingStats } from "./matchingSql.js";

interface MatchingInputs {
  roles: Role[];
  grade: number;
  stage: PersonStage;
  useProfile: boolean;
}

const saveScoredState = (userId: string, state: ScoredState | null) =>
  databasePool().query("update profiles set scored_key = $2, scored_at = $3, resume_mean = $4, resume_sd = $5 where id = $1", [
    userId,
    state?.key ?? null,
    state?.at ?? null,
    state?.resumeMean ?? null,
    state?.resumeSd ?? null,
  ]);

const formatSimilarity = (value: number | null) => (value === null ? "none" : value.toFixed(3));

// Scores every open job for the user and saves their matches (matchingSql.ts), or null without a confirmed profile or
// anything embedded to score by. SQL
// only, no AI call: confirming the profile embedded what it compares (embedConfirmedProfile.ts). An incremental run (a
// stale user opening the app) with the last full run's inputs and model grades only the jobs changed since.
export async function scoreMatches(userId: string, incremental = false): Promise<MatchingStats | null> {
  const inputs = matchingInputs(await loadProfileForMatching(userId), new Date());
  if (!inputs) return null;

  // Read once a run, so every job in it is graded by one model version.
  const args = matchingArgs(userId, inputs, (await modelInUse()).formula);
  const db = { queryAll: queryInParallel, query: (text: string, values: unknown[]) => databasePool().query(text, values) };
  const state = incremental
    ? ((
        await databasePool().query<ScoredState>(
          `select scored_key as key, scored_at::text as at, resume_mean as "resumeMean", resume_sd as "resumeSd"
           from profiles where id = $1 and scored_key is not null`,
          [userId],
        )
      ).rows[0] ?? null)
    : null;
  if (state && state.key === matchingKey(args)) {
    const stats = await scoreChanged(db, args, state);
    await saveScoredState(userId, { ...state, at: stats.at });
    return stats;
  }
  await saveScoredState(userId, null); // a run that fails part way leaves no state to build on
  // One save fewer than the statement's connections at once, so another run can still score.
  const stats = await scoreAndSave(db, args, DATABASE_CONNECTIONS - 1);
  await saveScoredState(userId, { key: matchingKey(args), at: stats.at, resumeMean: stats.resumeMean, resumeSd: stats.resumeSd });
  const best = inputs.roles.map((role, i) => `"${role.title}" best ${formatSimilarity(stats.best[i])}`).join(", ");
  console.log(
    `user ${userId}: ${stats.yours} in Yours (${stats.overCutoff} at the cutoff or more), ${stats.applied} applied to; ` +
      `${stats.saved} saved, ${stats.removed} removed; ${best}; ${stats.ads} ads, resume similarity mean ` +
      `${formatSimilarity(stats.resumeMean)} sd ${formatSimilarity(stats.resumeSd)}`,
  );
  return stats;
}

export function matchingInputs(savedProfile: unknown, now: Date): MatchingInputs | null {
  const profile = savedProfile as (ConfirmedProfile & { role_summaries: (string | null)[]; profile_hash: string | null }) | null;
  if (!profile?.level || profile.wanted_roles.length === 0) return null;
  // The roles normalised, without blanks or repeats, each with its first wording's summary (role_summaries[i] is
  // wanted_roles[i]'s).
  const summaryOf = new Map<string, string | null>();
  profile.wanted_roles.forEach((role, i) => {
    const title = normaliseTitle(role);
    if (title && !summaryOf.has(title)) summaryOf.set(title, profile.role_summaries[i] ?? null);
  });
  const roles = [...summaryOf].map(([title, summary]) => ({ title, summary }));
  const useProfile = profile.profile_hash !== null;
  // Nothing embedded to compare jobs with: no role with a summary and no profile embedding.
  if (!useProfile && roles.every((role) => role.summary === null)) return null;
  return {
    roles,
    grade: personGrade(profile.level, profile.years_experience),
    stage: personStage(profile.education, now, profile.level),
    useProfile,
  };
}

export function matchingArgs(userId: string, inputs: MatchingInputs, formula: MatchFormula): MatchingArgs {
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
