import { createHash } from "node:crypto";
import { loadProfile, loadProfileForMatching, saveProfile } from "../../../../../database/queries/profiles.js";
import { embedConfirmedProfile } from "../../ai/embedding/embedConfirmedProfile.js";
import { scoreMatches } from "../../matching/scoreMatches.js";
import { ConfirmedProfileSchema, type ConfirmedProfile } from "../profileSchemas.js";

export type ConfirmResult = { ok: true } | { ok: false; reason: string };

export interface PrepareMatchesData {
  userId: string;
}

export async function confirmProfile(
  queuePreparation: (data: PrepareMatchesData) => Promise<void>,
  userId: string,
  input: unknown,
): Promise<ConfirmResult> {
  const parsed = ConfirmedProfileSchema.safeParse(input); // the request body: any client can send anything
  if (!parsed.success) return { ok: false, reason: parsed.error.issues.map((issue) => issue.message).join("; ") };
  const confirmed = parsed.data;
  const hash = profileHash(confirmed);
  // The saved profile (not Gemini's)
  const previous = (await loadProfileForMatching(userId)) as { role_summaries: (string | null)[]; profile_hash: string | null } | null;
  // Nothing to save or embed if previous profile is unchanged
  const unchanged = previous?.profile_hash === hash && previous.role_summaries.every(Boolean);
  if (!unchanged) {
    await saveProfile(userId, confirmed); // throws on a database error: the route answers 500
    await queuePreparation({ userId }); // and so does a failed queueing
  } else await scoreMatches(userId);
  return { ok: true };
}

// We just extracted the embed function from above and put it on the other side of the queeu using this worker function wrapper
export async function prepareMatches({ userId }: PrepareMatchesData): Promise<void> {
  const profile = ConfirmedProfileSchema.parse(await loadProfile(userId)); // the hash is of the profile embedded
  const errors = await embedConfirmedProfile(userId, profile, profileHash(profile));
  if (errors.length > 0) throw new Error(errors.join("; "));
  await scoreMatches(userId);
}

const profileHash = (profile: ConfirmedProfile) => createHash("sha256").update(JSON.stringify(profile)).digest("hex");
