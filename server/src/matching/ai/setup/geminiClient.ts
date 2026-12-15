import { GoogleGenAI } from "@google/genai";
import { settings } from "../../../../../database/env.js";

// Generation and embeddings have separate quotas, so running out of one leaves the other working
type GeminiWork = "generation" | "embedding";

// Gemini was overloaded (503) or we're over a quota (429)
export class GeminiBusyError extends Error {
  readonly daily: boolean; // a per-day quota, which no backoff within the run will clear
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`Gemini returned HTTP ${status}: ${body.slice(0, 300)}`);
    this.daily = status === 429 && isDailyQuota(body);
  }
}

// The day's quota for this kind of work is used up. Thrown without calling Gemini until the quota resets.
export class GeminiDailyQuotaError extends Error {
  constructor(
    readonly work: GeminiWork,
    readonly resetsAt: number,
  ) {
    super(`Gemini's daily ${work} quota is used up until ${new Date(resetsAt).toISOString()}`);
  }
}

// Every model refused a generation request (429): the primary after one quick retry, then the fallback.
export class GeminiRefusedError extends Error {
  constructor(
    readonly models: string[],
    readonly last: Error,
  ) {
    super(`Gemini refused the request on ${models.join(" and ")}: ${last.message}`);
  }
}

// Whether a 429 body names a per-day quota (rather than a per-minute one) in its quotaId.
export function isDailyQuota(body: string): boolean {
  let details: unknown;
  try {
    details = JSON.parse(body)?.error?.details;
  } catch {
    return false;
  }
  return (
    Array.isArray(details) &&
    details.some(
      (detail: { violations?: unknown }) =>
        Array.isArray(detail?.violations) &&
        detail.violations.some(
          (violation: { quotaId?: unknown }) => typeof violation?.quotaId === "string" && violation.quotaId.includes("PerDay"),
        ),
    )
  );
}

let client: GoogleGenAI | undefined;

export function geminiClient(): GoogleGenAI {
  client ??= new GoogleGenAI({
    apiKey: settings.geminiApiKey,
    httpOptions: {
      // Every Gemini request goes through this: it turns a 429 or 503 into a GeminiBusyError for the caller to retry.
      // globalThis.fetch is looked up on each request, so a test that swaps it after the client exists still gets its stand-in.
      fetch: async (input, init) => {
        // The SDK has no timeout, so a request Gemini never answers would hold its slot forever.
        const timeout = AbortSignal.timeout(settings.geminiRequestTimeoutMs);
        const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
        const response = await globalThis.fetch(input, { ...init, signal });
        if (response.status !== 429 && response.status !== 503) return response;
        throw new GeminiBusyError(response.status, await response.text());
      },
    },
  });
  return client;
}

const BASE_DELAY_MS = 2_000; // expo backoff, doubled after each failed attempt: 2s, 4s, 8s
const MAX_DELAY_MS = 5 * 60_000;

export function retryDelayMs(attempt: number, retryAfterMs: number | null): number {
  const backoff = BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + Math.random() * 0.25);
  return Math.min(Math.max(backoff, retryAfterMs ?? 0), MAX_DELAY_MS);
}

// Gemini's "retryDelay": "23s" from the error body.
export function retryAfterMs(body: string): number | null {
  const [, delay] = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/) ?? [];
  return delay ? Number(delay) * 1000 : null;
}

const QUOTA_TIME_ZONE = "America/Los_Angeles"; // daily quotas reset at midnight Pacific time

// When Google's daily quota resets, once a daily 429 has said it's used up: per kind of work, and for generation per
// model (each model has its own daily quota).
const quotaResetsAt = new Map<string, number>();

const quotaKey = (work: GeminiWork, model?: string) => (model ? `${work}:${model}` : work);

// Throws GeminiDailyQuotaError, without calling Gemini, while Google's daily quota for this work (and model) is used up.
export function checkDailyQuota(work: GeminiWork, model?: string): void {
  const resetsAt = quotaResetsAt.get(quotaKey(work, model)) ?? 0;
  if (resetsAt > Date.now()) throw new GeminiDailyQuotaError(work, resetsAt);
}

// Records a daily 429: this work (on this model) is skipped until the quota resets (logged once).
export function markDailyQuotaUsedUp(work: GeminiWork, model?: string): GeminiDailyQuotaError {
  const now = Date.now();
  const key = quotaKey(work, model);
  if ((quotaResetsAt.get(key) ?? 0) <= now) {
    // The next midnight in Pacific time: 08:00 UTC in standard time and 07:00 in daylight time; the day after a change is
    // either.
    const today = pacificParts(now);
    const midnight = [7, 8].map((utcHour) => Date.UTC(today.year!, today.month! - 1, today.day! + 1, utcHour));
    quotaResetsAt.set(key, midnight.find((time) => pacificParts(time).hour === 0)!);
    console.warn(
      `Gemini's daily ${model ? `${model} ` : ""}${work} quota is used up: skipping it until ${new Date(quotaResetsAt.get(key)!).toISOString()}`,
    );
  }
  return new GeminiDailyQuotaError(work, quotaResetsAt.get(key)!);
}

function pacificParts(time: number): Partial<Record<Intl.DateTimeFormatPartTypes, number>> {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: QUOTA_TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
    })
      .formatToParts(new Date(time))
      .map((part) => [part.type, Number(part.value)]),
  );
}
