import { loadProfileForScoring } from "../../../../database/queries/profiles.js";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import type { ConfirmedProfile, ResumeProfile } from "../profile/profileSchemas.js";
import { loadResumeProfile } from "../profile/loadParsedResume.js";
import { DATABASE_CONNECTIONS, databasePool, queryInParallel } from "../../../../database/client.js";
import { personGrade, personStage, type PersonFacts } from "../profile/personStageAndGrade.js";
import type { MatchFormula } from "./matchFormula.js";
import { modelInUse } from "./modelInUse.js";
import { profileDetails, profileHash, profileText } from "../embedding/profileText.js";
import {
  scoreAndSave,
  scoreChanged,
  scoringKey,
  type Role,
  type ScoredState,
  type SavingProgress,
  type ScoringArgs,
  type ScoringStats,
} from "./scoringSql.js";

// What a run tells as it goes (scoringEvents.ts sends it on to the API).
export type RunEvent = { kind: "progress"; scored: number; total: number; found: number } | { kind: "saved"; jobIds: string[] };

interface ScoringInputs {
  roles: Role[];
  candidate: PersonFacts;
  useProfile: boolean;
  staleProfile: boolean; // its embedding is of text the profile no longer has (a resume parsed since they confirmed)
}

const saveScoredState = (userId: string, state: ScoredState | null) =>
  databasePool().query("update profiles set scored_state = $2 where id = $1", [userId, state]);

const formatSimilarity = (value: number | null) => (value === null ? "none" : value.toFixed(3));

// Scores every open job for the user and saves their matches (scoringSql.ts). SQL only, no AI call: confirming the profile
// embedded what it compares (embedConfirmedProfile.ts). A run with errors fails its queue job, so pg-boss tries it again.
export async function scoreMatches(
  userId: string,
  { onEvent = async () => {}, incremental = false }: { onEvent?: (event: RunEvent) => unknown; incremental?: boolean } = {},
): Promise<{ outcome: "scored" | "nothing to score"; stats: ScoringStats | null; errors: string[] }> {
  const errors: string[] = [];
  const [savedProfile, parsedResume, jobCount] = await Promise.all([
    loadProfileForScoring(userId),
    loadResumeProfile(userId).catch((err) => {
      errors.push(`loading their resume failed: ${(err as Error).message}`);
      return null;
    }),
    databasePool()
      .query<{ n: number }>("select count(*)::int as n from jobs where summary_embedding is not null", [])
      .then(({ rows }) => rows[0]!.n)
      .catch(() => 0),
  ]);
  const inputs = scoringInputs(savedProfile, parsedResume, new Date());
  if (!inputs) {
    console.log(`user ${userId}: no confirmed profile, nothing to score`);
    return { outcome: "nothing to score", stats: null, errors };
  }
  if (inputs.staleProfile) console.log(`user ${userId}: their profile's embedding is of the profile they last confirmed`);

  try {
    await onEvent({ kind: "progress", scored: 0, total: jobCount, found: 0 });
    const runProgress = { found: 0 }; // Yours matches saved so far
    // Read once a run, so every job in it is graded by one model version.
    const args = scoringArgs(userId, inputs, (await modelInUse()).formula);
    const db = { queryAll: queryInParallel, query: (text: string, values: unknown[]) => databasePool().query(text, values) };
    // An incremental run (a stale user opening the app) with the last full run's inputs and model grades only the jobs
    // changed since; any other run scores every job.
    const state = incremental
      ? ((await databasePool().query<{ s: ScoredState | null }>("select scored_state as s from profiles where id = $1", [userId])).rows[0]
          ?.s ?? null)
      : null;
    if (state && state.key === scoringKey(args)) {
      const stats = await scoreChanged(db, args, state, { onSaved: (progress) => tellSaved(onEvent, runProgress, progress) });
      await saveScoredState(userId, { ...state, at: stats.at });
      console.log(`user ${userId}: changed jobs only, ${stats.saved} matches saved`);
      return { outcome: "scored", stats, errors };
    }
    await saveScoredState(userId, null); // a run that fails part way leaves no state to build on
    // One save fewer than the statement's connections at once, so another run can still score.
    const stats = await scoreAndSave(db, args, {
      onSaved: (progress) => tellSaved(onEvent, runProgress, progress),
      concurrency: DATABASE_CONNECTIONS - 1,
    });
    await saveScoredState(userId, { key: scoringKey(args), at: stats.at, resumeMean: stats.resumeMean, resumeSd: stats.resumeSd });
    const best = inputs.roles.map((role, i) => `"${role.title}" best ${formatSimilarity(stats.best[i])}`).join(", ");
    console.log(
      `user ${userId}: ${stats.yours} in Yours (${stats.overCutoff} at the cutoff or more), ${stats.applied} applied to; ` +
        `${stats.saved} saved, ${stats.removed} removed; ${best}; ${stats.ads} ads, resume similarity mean ` +
        `${formatSimilarity(stats.resumeMean)} sd ${formatSimilarity(stats.resumeSd)}`,
    );
    return { outcome: "scored", stats, errors };
  } catch (err) {
    errors.push(`scoring failed: ${(err as Error).message}`);
    return { outcome: "scored", stats: null, errors };
  }
}

async function tellSaved(onEvent: (event: RunEvent) => unknown, runProgress: { found: number }, progress: SavingProgress) {
  const yoursJobIds = progress.saved.filter((match) => match.inYours).map((match) => match.id);
  runProgress.found += yoursJobIds.length;
  if (yoursJobIds.length > 0) await onEvent({ kind: "saved", jobIds: yoursJobIds });
  await onEvent({ kind: "progress", scored: progress.scored, total: progress.scored, found: runProgress.found });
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
    candidate: {
      level: details.level,
      yearsExperience: details.years_experience,
      stage: personStage(details.education, now, details.level),
    },
    useProfile: savedProfileHash !== null,
    staleProfile: savedProfileHash !== null && savedProfileHash !== profileHash(profileText(details)),
  };
}

export function scoringArgs(userId: string, inputs: ScoringInputs, formula: MatchFormula): ScoringArgs {
  const { roles, candidate, useProfile } = inputs;
  return {
    userId,
    roles,
    useProfile,
    grade: personGrade(candidate.level, candidate.yearsExperience),
    stage: candidate.stage,
    formula,
  };
}
