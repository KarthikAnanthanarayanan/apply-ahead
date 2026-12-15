import { setTimeout as sleep } from "node:timers/promises";
import { ApiError, GoogleGenAI } from "@google/genai";
import { settings } from "../../../../../database/env.js";

// Sentinel error for error handling and is thrown while the model's daily quota is used up.
export const dailyQuotaUsedUp = new Error("Gemini's daily quota is used up");

// AI connection
export const gemini = new GoogleGenAI({ apiKey: settings.geminiApiKey, httpOptions: { timeout: settings.geminiRequestTimeoutMs } });

const MAX_ATTEMPTS = 3;
const BASE_DELAY_MS = 1_000; // doubled after each failed attempt, expo backoff
const DAILY_QUOTA_SKIP_MS = 60 * 60_000; // amount of time its skipped for

const skippedUntil = new Map<string, number>(); // model -> when to try it again after a daily 429

// Sends to the model until it answers: a 429 or 503 is retried with backoff (at least Gemini's retryDelay) and a daily 429 limit reached skips that model for an hour
// Note it still goes through the rate limits as those are wrappers in the send function
export async function withRetries<T>(model: string, send: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    if ((skippedUntil.get(model) ?? 0) > Date.now()) throw dailyQuotaUsedUp; // stop sending reqs if we still wait for it to be unskipped
    try {
      return await send();
    } catch (err) {
      if (!(err instanceof ApiError) || (err.status !== 429 && err.status !== 503)) throw err;
      if (err.status === 429 && err.message.includes("PerDay")) {
        skippedUntil.set(model, Date.now() + DAILY_QUOTA_SKIP_MS);
        console.warn(`Gemini's daily quota for ${model} is used up: skipping it for an hour`);
      } else if (attempt === MAX_ATTEMPTS) {
        throw new Error(`Gemini refused the request on ${model}: ${err.message}`); // withRetries → generateStructured → askGeminiForProfile → parseResume → pg-boss retries the parse, or on its last attempt the resume is marked failed
      } else {
        const asked = err.message.match(/"retryDelay"\s*:\s*"([\d.]+)s"/)?.[1]; // Gemini's "retryDelay": "23s", if it gave one
        if (asked) {
          await sleep(Number(asked) * 1_000);
        } else {
          await sleep(BASE_DELAY_MS * 2 ** (attempt - 1)); // 1s, then 2s...
        }
      }
    }
  }
}
