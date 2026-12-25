import { setTimeout as sleep } from "node:timers/promises";
import type { Context } from "hono";
import { countMatches } from "../../../../database/queries/jobBoards/feed/matches.js";
import { areMatchesStale, loadProfile, loadProfileForMatching } from "../../../../database/queries/matching/profile/profiles.js";
import { scoreMatches } from "../../../matching/matching/scoreMatches.js";

const scoring = new Map<string, Promise<unknown>>();

// GET /profile
// The user's saved profile and how many jobs are in Yours. Stale matches are scored again first.
export async function getProfile(c: Context) {
  const userId = c.get("userId");
  if ((await areMatchesStale(userId)) && (await loadProfileForMatching(userId))?.role_summaries.every(Boolean)) {
    const run =
      scoring.get(userId) ??
      scoreMatches(userId)
        .catch((err: Error) => console.error("Scoring matches again failed:", err.stack))
        .finally(() => scoring.delete(userId));
    scoring.set(userId, run);
    await Promise.race([run, sleep(20_000, null, { ref: false })]);
  }
  const [profile, matches] = await Promise.all([loadProfile(userId), countMatches(userId)]);
  return c.json({ profile, matches });
}
