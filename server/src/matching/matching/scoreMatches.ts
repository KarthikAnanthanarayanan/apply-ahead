import { loadProfileForMatching } from "../../../../database/queries/profiles.js";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import { DATABASE_CONNECTIONS, databasePool } from "../../../../database/client.js";
import { personGrade, personStage } from "../profile/helpers/personStageAndGrade.js";
import type { Model } from "./matchFormula.js";
import { modelInUse } from "./modelInUse.js";
import { scoreAndSave, scoreChanged, matchingKey, type MatchingArgs, type ScoredState } from "./matchingSql.js";

const saveScoredState = (userId: string, state: ScoredState | null) =>
  databasePool().query("update profiles set scored_key = $2, scored_at = $3, resume_mean = $4, resume_sd = $5 where id = $1", [
    userId,
    state?.key ?? null,
    state?.at ?? null,
    state?.resumeMean ?? null,
    state?.resumeSd ?? null,
  ]);

const formatSimilarity = (value: number | null) => (value === null ? "none" : value.toFixed(3));

// Scores every open job for the user and saves their matches, or null without a confirmed profile or anything embedded
// to score by. An incremental run (a stale user opening the app) with the last full run's key grades only the jobs
// changed since.
export async function scoreMatches(userId: string, incremental = false) {
  const args = matchingArgs(userId, await loadProfileForMatching(userId), await modelInUse(), new Date());
  if (!args) return null;
  const key = matchingKey(args);
  const { rows } = await databasePool().query<ScoredState>(
    `select scored_key as key, scored_at::text as at, resume_mean as "resumeMean", resume_sd as "resumeSd"
     from profiles where id = $1 and scored_key is not null`,
    [userId],
  );
  const state = rows[0];
  if (incremental && state?.key === key) {
    const stats = await scoreChanged(args, state);
    await saveScoredState(userId, { ...state, at: stats.at });
    return stats;
  }

  await saveScoredState(userId, null); // a run that fails part way leaves no state to build on
  // One save fewer than the connections at once, so another run's statement can still start.
  const stats = await scoreAndSave(args, DATABASE_CONNECTIONS - 1);
  await saveScoredState(userId, { key, at: stats.at, resumeMean: stats.resumeMean, resumeSd: stats.resumeSd });
  const best = args.roles.map((role, i) => `"${role.title}" best ${formatSimilarity(stats.best[i])}`).join(", ");
  console.log(
    `user ${userId}: ${stats.yours} in Yours (${stats.overCutoff} at the cutoff or more), ${stats.applied} applied to; ` +
      `${stats.saved} saved, ${stats.removed} removed; ${best}; ${stats.ads} ads, resume similarity mean ` +
      `${formatSimilarity(stats.resumeMean)} sd ${formatSimilarity(stats.resumeSd)}`,
  );
  return stats;
}

// The matching statement's inputs for a confirmed profile, or null without one or anything embedded to compare jobs with.
// Roles are normalised without blanks or repeats, each with its first wording's summary: wanted_roles
// ["Registered Nurse", " midwife ", "registered nurse"] -> roles [{ title: "registered nurse", ... }, { title: "midwife", ... }].
export function matchingArgs(
  userId: string,
  profile: Awaited<ReturnType<typeof loadProfileForMatching>>,
  model: Model,
  now: Date,
): MatchingArgs | null {
  if (!profile?.level || profile.wanted_roles.length === 0) return null;
  const summaryOf = new Map<string, string | null>();
  profile.wanted_roles.forEach((role, i) => {
    const title = normaliseTitle(role);
    if (title && !summaryOf.has(title)) summaryOf.set(title, profile.role_summaries[i] ?? null);
  });
  const roles = [...summaryOf].map(([title, summary]) => ({ title, summary }));
  const useProfile = profile.profile_hash !== null;
  if (!useProfile && roles.every((role) => role.summary === null)) return null;
  return {
    userId,
    roles,
    useProfile,
    grade: personGrade(profile.level, profile.years_experience),
    stage: personStage(profile.education, now, profile.level),
    model,
  };
}
