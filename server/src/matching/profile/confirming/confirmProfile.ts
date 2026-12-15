import { loadProfileForScoring, saveProfile } from "../../../../../database/queries/profiles.js";
import { embedConfirmedProfile } from "../../ai/embedding/embedConfirmedProfile.js";
import { profileHash, profileText } from "../../ai/embedding/profileText.js";
import { scoreMatches } from "../../scoring/scoreMatches.js";
import { ConfirmedProfileSchema } from "../profileSchemas.js";

export type ConfirmResult = { ok: true; errors: string[]; yours: number } | { ok: false; reason: string };

// Saves what the user confirmed and embeds what scoring compares, when it differs from what's saved, then scores.
export async function confirmProfile(userId: string, input: unknown): Promise<ConfirmResult> {
  const parsed = ConfirmedProfileSchema.safeParse(input); // the request body: any client can send anything
  if (!parsed.success) return { ok: false, reason: parsed.error.issues.map((issue) => issue.message).join("; ") };
  const confirmed = parsed.data;
  // The saved profile (not Gemini's), read through the schema so its keys are in the same order as the confirmed one's.
  const previous = (await loadProfileForScoring(userId)) as { role_summaries: (string | null)[]; profile_hash: string | null } | null;
  const text = profileText(confirmed);
  const textEmbedded = previous?.profile_hash === profileHash(text);
  // Nothing to save or embed if previous profile is unchanged
  const unchanged =
    textEmbedded &&
    previous!.role_summaries.every(Boolean) &&
    JSON.stringify(ConfirmedProfileSchema.safeParse(previous).data) === JSON.stringify(confirmed);
  let errors: string[] = [];
  if (!unchanged) {
    await saveProfile(userId, confirmed); // throws on a database error: the route answers 500
    errors = await embedConfirmedProfile(userId, confirmed, textEmbedded ? null : text);
  }
  const stats = await scoreMatches(userId);
  // Nothing could be embedded (no role summary, no profile embedding), so there was nothing to score by.
  if (!stats) return { ok: false, reason: "We couldn't read your profile just now. Please save it again in a minute." };
  return { ok: true, errors, yours: stats.yours };
}
