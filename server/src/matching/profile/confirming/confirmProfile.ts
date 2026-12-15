import { loadProfileForScoring, saveProfile } from "../../../../../database/queries/profiles.js";
import { embedConfirmedProfile } from "../../ai/embedding/embedConfirmedProfile.js";
import { scoreMatches } from "../../scoring/scoreMatches.js";
import { ConfirmedProfileSchema } from "../profileSchemas.js";

export type ConfirmResult = { ok: true; errors: string[]; yours: number } | { ok: false; reason: string };

// Saves what the user confirmed and embeds what scoring compares
export async function confirmProfile(userId: string, input: unknown): Promise<ConfirmResult> {
  const parsed = ConfirmedProfileSchema.safeParse(input); // see if user input etc. messed up gemini profile parsing
  if (!parsed.success) return { ok: false, reason: parsed.error.issues.map((issue) => issue.message).join("; ") };
  const previous = (await loadProfileForScoring(userId)) as { profile_hash: string | null } | null;
  await saveProfile(userId, parsed.data);
  const errors = await embedConfirmedProfile(userId, parsed.data, previous?.profile_hash ?? null);
  const stats = await scoreMatches(userId);
  return { ok: true, errors, yours: stats?.yours ?? 0 };
}
