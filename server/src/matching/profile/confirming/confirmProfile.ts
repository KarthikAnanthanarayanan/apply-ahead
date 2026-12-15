import { loadProfileForScoring, saveProfile } from "../../../../../database/queries/profiles.js";
import { embedConfirmedProfile } from "../../ai/embedding/embedConfirmedProfile.js";
import { ConfirmedProfileSchema, type ConfirmedProfile } from "../profileSchemas.js";
import { normaliseTitle } from "../../../../../database/queries/titles.js";

export type ConfirmResult = { ok: true; errors: string[] } | { ok: false; reason: string };

// A saved profile: with its roles' summaries and its embedding's hash.
type SavedProfile = ConfirmedProfile & { role_summaries: (string | null)[]; profile_hash: string | null };

// The user's scoring runs, through pg-boss.
export interface ScoringQueue {
  queue: (userId: string) => Promise<void>;
  lastRunFailed: (userId: string) => Promise<boolean>; // their newest run failed its last attempt
}

const rolesKey = (profile: ConfirmedProfile) =>
  JSON.stringify([...new Set(profile.wanted_roles.map(normaliseTitle).filter(Boolean))].sort());
const detailsKey = (profile: ConfirmedProfile) =>
  JSON.stringify(normalisedContent([profile.education, profile.experience, profile.projects]));

// Saves what the user confirmed, with what scoring compares (embedConfirmedProfile.ts: their roles' summaries and their profile's
// embedding, each embedded only when new), then queues a scoring run when anything that decides their matches changed.
// The run is SQL alone, so it starts at once. errors: what couldn't be embedded (the run scores without it, and the
// next confirm tries again).
export async function confirmProfile(scoring: ScoringQueue, userId: string, input: unknown): Promise<ConfirmResult> {
  const parsed = ConfirmedProfileSchema.safeParse(input); // checks user input (mostly Gemini suggestions + their edits)
  if (!parsed.success) return { ok: false, reason: parsed.error.issues.map((issue) => issue.message).join("; ") };
  const confirmed = parsed.data;

  const previous = (await loadProfileForScoring(userId)) as SavedProfile | null;
  // Whether the roles (normalised, in any order, without blanks or repeats), level or details changed (spacing alone
  // isn't a change). A profile never confirmed (no level or roles) has changed: a confirmed one always has both.
  const changed =
    !previous ||
    previous.wanted_roles.length === 0 ||
    rolesKey(previous) !== rolesKey(confirmed) ||
    previous.level !== confirmed.level ||
    detailsKey(previous) !== detailsKey(confirmed);
  await saveProfile(userId, confirmed);
  const prepared = await embedConfirmedProfile(userId, confirmed, previous, true);

  // Any change rescores the user's whole list. A run that last failed is tried again on any save.
  if (changed || prepared.changed || (await scoring.lastRunFailed(userId))) await scoring.queue(userId);
  return { ok: true, errors: prepared.errors };
}

// Every text in the value trimmed, with runs of whitespace as one space, so an edit that only moves spaces is none.
function normalisedContent(value: unknown): unknown {
  if (typeof value === "string") return value.replace(/\s+/g, " ").trim();
  if (Array.isArray(value)) return value.map(normalisedContent);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalisedContent(item)]));
  return value;
}
