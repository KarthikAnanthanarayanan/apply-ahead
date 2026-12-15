import { databasePool } from "../../../../../../database/client.js";
import type { ConfirmedProfile } from "../../../profile/helpers/profileSchemas.js";
import { embedProfile } from "./profileText.js";
import { embedSummaryIfNew, roleSummaries } from "./roleSummaries.js";
import { embedTitlesIfNew } from "./roleTitles.js";

// Embeds the confirmed profile's
// 1. role summaries: ("software engineer intern", "entry") -> [0.0213, -0.1187, 0.0452, ...]
// 2. role titles: ("software engineer") -> [0.0871, 0.0034, -0.0629, ...]
// 3. profile text: { level: "entry", education: [...], skills: ["TypeScript", "Go", ...], experience: [...], projects: [...] } -> [-0.0145, 0.0732, 0.0218, ...]
export async function embedConfirmedProfile(userId: string, profile: ConfirmedProfile, hash: string): Promise<void> {
  const summaries = roleSummaries(profile);

  await Promise.all([
    embedSummaryIfNew(summaries), // role_summaries
    embedTitlesIfNew(profile), // title_embeddings
    embedProfile(userId, profile), // profiles
  ]);

  // Only once all three succeeded: the roles' summaries and the hash that marks this profile as embedded.
  await databasePool().query("update profiles set role_summaries = $2::text[], profile_hash = $3 where id = $1", [userId, summaries, hash]);
}
