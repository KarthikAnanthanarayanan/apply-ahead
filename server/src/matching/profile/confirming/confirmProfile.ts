import { createHash } from "node:crypto";
import { loadProfileForMatching, saveProfile } from "../../../../../database/queries/profiles.js";
import { embedConfirmedProfile } from "../../ai/embedding/embedConfirmedProfile.js";
import { scoreMatches } from "../../matching/scoreMatches.js";
import { ConfirmedProfileSchema } from "../profileSchemas.js";

export type ConfirmResult = { ok: true; errors: string[]; yours: number } | { ok: false; reason: string };

export async function confirmProfile(userId: string, input: unknown): Promise<ConfirmResult> {
  const parsed = ConfirmedProfileSchema.safeParse(input); // the request body: any client can send anything
  if (!parsed.success) return { ok: false, reason: parsed.error.issues.map((issue) => issue.message).join("; ") };
  const confirmed = parsed.data;
  const hash = createHash("sha256").update(JSON.stringify(confirmed)).digest("hex");
  // The saved profile (not Gemini's)
  const previous = (await loadProfileForMatching(userId)) as { role_summaries: (string | null)[]; profile_hash: string | null } | null;
  // Nothing to save or embed if previous profile is unchanged
  const unchanged = previous?.profile_hash === hash && previous.role_summaries.every(Boolean);
  let errors: string[] = [];
  if (!unchanged) {
    await saveProfile(userId, confirmed, hash); // throws on a database error: the route answers 500
    errors = await embedConfirmedProfile(userId, confirmed);
  }
  const stats = await scoreMatches(userId);
  return { ok: true, errors, yours: stats?.yours ?? 0 };
}
