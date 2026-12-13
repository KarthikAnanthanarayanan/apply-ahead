import { DAY_MS, statedDay } from "../../shared/time.js";
import { jobDescription } from "./jobDescription.js";

// An ad that says it no longer takes applications. "Evaluated until the position has been filled" and "not accepting
// applications from third party services" are open jobs, so only these exact forms count.
const CLOSED_DESCRIPTION = [
  /\bapplications\b[^.\n]{0,60}?\b(are|have) (now |currently )?(closed|ended)\b/i,
  /\bthis (role|position|job|vacancy|posting) (is (now )?closed|has (now )?(been filled|closed))\b/i,
  /\bno longer (accepting|taking|receiving) applications\b/i,
];

const MAX_DESCRIPTION_CHARS = 50_000;

const CLOSING =
  /\b(?:(?:applications?|ads?|adverts?|advertisements?|job|role|position|posting|vacancy)\s+(?:will\s+)?(?:close|closes|closing)|closing date)\b([^\n]{0,80})/gi;
const CLOSED_AFTER_MS = 2 * DAY_MS;

export function saysApplicationsClosed(raw: unknown): boolean {
  const text = jobDescription(raw, MAX_DESCRIPTION_CHARS);
  if (CLOSED_DESCRIPTION.some((pattern) => pattern.test(text))) return true;
  return [...text.matchAll(CLOSING)].some(([, after]) => {
    const closes = statedDay(after!);
    return closes !== null && Date.now() - closes > CLOSED_AFTER_MS;
  });
}
