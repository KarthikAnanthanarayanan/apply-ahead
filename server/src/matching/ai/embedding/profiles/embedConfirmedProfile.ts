import { databasePool } from "../../../../../../database/client.js";
import type { ConfirmedProfile } from "../../../profile/helpers/profileSchemas.js";
import { embedProfile } from "./profileText.js";
import { embedRoleSummaries, roleSummaries } from "./roleSummaries.js";
import { embedRoleTitles } from "./roleTitles.js";

// Embeds the profile's role summaries, role titles and text, then saves the summaries and the hash that marks it embedded.
export async function embedConfirmedProfile(userId: string, profile: ConfirmedProfile, hash: string): Promise<void> {
  const summaries = roleSummaries(profile);
  await Promise.all([embedRoleSummaries(summaries), embedRoleTitles(profile), embedProfile(userId, profile)]);
  await databasePool().query("update profiles set role_summaries = $2::text[], profile_hash = $3 where id = $1", [userId, summaries, hash]);
}
