import { setTimeout as sleep } from "node:timers/promises";
import { ApiError, GoogleGenAI } from "@google/genai";
import { settings } from "../../../../../database/env.js";

// Sentinel error for error handling and is thrown while the model's daily quota is used up.
export const dailyQuotaUsedUp = new Error("Gemini's daily quota is used up");

// AI connection
export const gemini = new GoogleGenAI({ apiKey: settings.geminiApiKey, httpOptions: { timeout: settings.geminiRequestTimeoutMs } });

const MAX_ATTEMPTS = 3;
const BASE_DELAY_MS = 1_000; // doubled after each failed attempt, lowk expo backoff
const MAX_DELAY_MS = 5 * 60_000; //
const DAILY_QUOTA_SKIP_MS = 60 * 60_000;

const skippedUntil = new Map<string, number>(); // model -> when to try it again after a daily 429

// Sends to the model until it answers: a 429 or 503 is retried with backoff (at least Gemini's retryDelay) and a daily 429 limit reached skips that model for an hour
// Note it still goes through the rate limits as those are wrappers in the send function
export async function withRetries<T>(model: string, send: (model: string) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    if ((skippedUntil.get(model) ?? 0) > Date.now()) throw dailyQuotaUsedUp;
    try {
      return await send(model);
    } catch (err) {
      if (!(err instanceof ApiError) || (err.status !== 429 && err.status !== 503)) throw err;
      if (err.status === 429 && err.message.includes("PerDay")) {
        skippedUntil.set(model, Date.now() + DAILY_QUOTA_SKIP_MS);
        console.warn(`Gemini's daily quota for ${model} is used up: skipping it for an hour`);
      } else if (attempt === MAX_ATTEMPTS) {
        throw new Error(`Gemini refused the request on ${model}: ${err.message}`);
      } else {
        const askedMs = Number(err.message.match(/"retryDelay"\s*:\s*"([\d.]+)s"/)?.[1] ?? 0) * 1000;
        const backoffMs = BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + Math.random() * 0.25);
        await sleep(Math.min(Math.max(askedMs, backoffMs), MAX_DELAY_MS));
      }
    }
  }
}
