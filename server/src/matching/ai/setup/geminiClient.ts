import { setTimeout as sleep } from "node:timers/promises";
import { ApiError, GoogleGenAI } from "@google/genai";
import { settings } from "../../../../../database/env.js";

// Thrown while every model's daily quota is used up.
export const dailyQuotaUsedUp = new Error("Gemini's daily quota is used up on every model");

let client: GoogleGenAI | undefined;

export function geminiClient(): GoogleGenAI {
  client ??= new GoogleGenAI({ apiKey: settings.geminiApiKey, httpOptions: { timeout: settings.geminiRequestTimeoutMs } });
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
  let last: Error | undefined;
  for (const model of models) {
    for (let attempt = 1; (skippedUntil.get(model) ?? 0) <= Date.now(); attempt++) {
      try {
        return await send(model);
      } catch (err) {
        if (!(err instanceof ApiError) || (err.status !== 429 && err.status !== 503)) throw err;
        last = err;
        if (err.status === 429 && err.message.includes("PerDay")) {
          skippedUntil.set(model, Date.now() + DAILY_QUOTA_SKIP_MS);
          console.warn(`Gemini's daily quota for ${model} is used up: skipping it for an hour`);
        } else if (attempt === MAX_ATTEMPTS) {
          break;
        } else {
          const askedMs = Number(err.message.match(/"retryDelay"\s*:\s*"([\d.]+)s"/)?.[1] ?? 0) * 1000;
          const backoffMs = BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + Math.random() * 0.25);
          await sleep(Math.min(Math.max(askedMs, backoffMs), MAX_DELAY_MS));
        }
      }
    }
  }
  if (models.every((model) => (skippedUntil.get(model) ?? 0) > Date.now())) throw dailyQuotaUsedUp;
  throw new Error(`Gemini refused the request on ${models.join(" and ")}: ${last!.message}`);
}
