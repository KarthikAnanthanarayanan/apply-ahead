import type { Context } from "hono";
import { countMatches } from "../../../../database/queries/jobBoards/feed/matches.js";
import { areMatchesStale, loadProfile } from "../../../../database/queries/matching/profile/profiles.js";
import { scoreMatches } from "../../../matching/matching/scoreMatches.js";
import type { ApiEnv } from "../../middleware.js";

// GET /profile
// The user's saved profile and how many jobs are in Yours. Stale matches are scored again first.
export async function getProfile(c: Context<ApiEnv>) {
  const userId = c.get("userId");
  if (await areMatchesStale(userId)) await scoreMatches(userId);
  const [profile, matches] = await Promise.all([loadProfile(userId), countMatches(userId)]);
  return c.json({ profile, matches });
}
