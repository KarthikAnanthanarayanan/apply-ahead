import { setTimeout as sleep } from "node:timers/promises";
import { GoogleGenAI } from "@google/genai";
import { settings } from "../../../../../database/env.js";

// Gemini answered 429 (over a quota; daily when it's the day's quota) or 503 (overloaded).
export class GeminiBusyError extends Error {
  readonly daily: boolean;
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`Gemini returned HTTP ${status}: ${body.slice(0, 300)}`);
    this.daily = status === 429 && body.includes("PerDay");
  }
}

// Every model refused the request; daily when each is skipped for its used-up daily quota.
export class GeminiRefusedError extends Error {
  constructor(
    models: string[],
    readonly daily: boolean,
    last?: Error,
  ) {
    super(`Gemini refused the request on ${models.join(" and ")}: ${last?.message ?? "daily quota used up"}`);
  }
}

let client: GoogleGenAI | undefined;

export function geminiClient(): GoogleGenAI {
  client ??= new GoogleGenAI({
    apiKey: settings.geminiApiKey,
    httpOptions: {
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

const MAX_ATTEMPTS = 3; // on each model
const BASE_DELAY_MS = 1_000; // doubled after each failed attempt
const MAX_DELAY_MS = 5 * 60_000;
const DAILY_QUOTA_SKIP_MS = 60 * 60_000;

const skippedUntil = new Map<string, number>(); // model -> when to try it again after a daily 429

// Sends to each model in turn until one answers: a 429 or 503 is retried with backoff (at least Gemini's retryDelay),
// and a daily 429 skips that model for an hour.
export async function withRetriesAndFallback<T>(models: string[], send: (model: string) => Promise<T>): Promise<T> {
  let last: GeminiBusyError | undefined;
  for (const model of models) {
    for (let attempt = 1; (skippedUntil.get(model) ?? 0) <= Date.now(); attempt++) {
      try {
        return await send(model);
      } catch (err) {
        if (!(err instanceof GeminiBusyError)) throw err;
        last = err;
        if (err.daily) {
          skippedUntil.set(model, Date.now() + DAILY_QUOTA_SKIP_MS);
          console.warn(`Gemini's daily quota for ${model} is used up: skipping it for an hour`);
        } else if (attempt === MAX_ATTEMPTS) {
          break;
        } else {
          const askedMs = Number(err.body.match(/"retryDelay"\s*:\s*"([\d.]+)s"/)?.[1] ?? 0) * 1000;
          const backoffMs = BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + Math.random() * 0.25);
          await sleep(Math.min(Math.max(askedMs, backoffMs), MAX_DELAY_MS));
        }
      }
    }
  }
  const daily = models.every((model) => (skippedUntil.get(model) ?? 0) > Date.now());
  throw new GeminiRefusedError(models, daily, last);
}
