import { createHash } from "node:crypto";
import { loadProfile, loadProfileForMatching, saveProfile } from "../../../../database/queries/matching/profile/profiles.js";
import { embedConfirmedProfile } from "../../ai/embedding/profiles/embedConfirmedProfile.js";
import { scoreMatches } from "../../matching/scoreMatches.js";
import { ConfirmedProfileSchema, type ConfirmedProfile } from "../helpers/profileSchemas.js";
import type { Refused } from "../../../jobBoards/feed/shared.js";

export type ConfirmResult = { ok: true } | Refused;

export async function confirmProfile(
  queuePreparation: (userId: string) => Promise<void>,
  userId: string,
  input: unknown,
): Promise<ConfirmResult> {
  const parsed = ConfirmedProfileSchema.safeParse(input); // the request body: any client can send anything
  if (!parsed.success) return { ok: false, reason: parsed.error.issues.map((issue) => issue.message).join("; ") };
  const confirmed = parsed.data;
  const hash = profileHash(confirmed);
  // The saved profile (not Gemini's)
  const previous = await loadProfileForMatching(userId);
  // Nothing to save or embed if previous profile is unchanged
  const saved = ConfirmedProfileSchema.safeParse(await loadProfile(userId)).data;
  const unchanged = previous?.profile_hash === hash && previous.role_summaries.every(Boolean) && !!saved && profileHash(saved) === hash;
  if (!unchanged) {
    await saveProfile(userId, confirmed); // throws on a database error: the route answers 500
    await queuePreparation(userId); // and so does a failed queueing
  } else await scoreMatches(userId);
  return { ok: true };
}

// We just extracted the embed function from above and put it on the other side of the queeu using this worker function wrapper
export async function prepareMatches(userId: string): Promise<void> {
  const profile = ConfirmedProfileSchema.parse(await loadProfile(userId)); // the hash is of the profile embedded
  await embedConfirmedProfile(userId, profile, profileHash(profile)); // hash is only saved after embedding is done so it circularly helps hash validation above
  await scoreMatches(userId);
}

const profileHash = (profile: ConfirmedProfile) => createHash("sha256").update(JSON.stringify(profile)).digest("hex");
