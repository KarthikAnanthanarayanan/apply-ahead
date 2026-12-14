import type { z } from "zod";
import * as chrono from "chrono-node";

// An error's message, with its cause's when it has one ("fetch failed (getaddrinfo ENOTFOUND ...)").
export function errorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause instanceof Error ? ` (${err.cause.message})` : "";
  return `${err.message}${cause}`;
}

// Every problem Zod found with an input, for the user.
export function validationMessage(error: z.ZodError): string {
  return error.issues.map((issue) => issue.message).join("; ");
}

const LINE_BREAKS = /[\r\n\v\f\u0085\u2028\u2029]+/g;

// Input:
//   Senior Engineer
//   Sydney
// Output:
//   Senior Engineer Sydney
export function withoutLineBreaks(text: string): string {
  return text.replace(LINE_BREAKS, " ");
}

export const DAY_MS = 24 * 60 * 60 * 1000;

// English dates as written, day first ("03/04/2026" is 3 April), without "yesterday" or "3 days ago".
const DAY_FIRST_DATES = new chrono.Chrono(chrono.en.configuration.createConfiguration(true, true));

// A date is a short phrase: only the start of a longer text is read, as chrono's casual parsing is quadratic (a 1 MB
// text takes seconds).
const MAX_DATE_CHARS = 200;

// The first day in text whose day, month and year are all given ("3 March 2026", "March 3rd, 2026", "03/04/2026"; with
// relative, also "today", "yesterday" and "3 days ago"), as midnight UTC that day; null when there's none.
export function statedDay(text: string, relative = false): number | null {
  const found = (relative ? chrono.en.GB : DAY_FIRST_DATES)
    .parse(text.slice(0, MAX_DATE_CHARS), { instant: new Date(Date.now()), timezone: 0 })
    .find((result) => (["day", "month", "year"] as const).every((part) => result.start.isCertain(part)));
  return found ? Math.floor(found.start.date().getTime() / DAY_MS) * DAY_MS : null;
}
