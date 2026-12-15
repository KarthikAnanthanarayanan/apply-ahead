import { setTimeout as sleep } from "node:timers/promises";
import { settings } from "../../../../../database/env.js";

const MAX_IN_FLIGHT = 12;
const WINDOW_MS = 60_000; // the per-minute limit's minute
const CHECK_EVERY_MS = 100; // how often a waiting request checks for room

let inFlight = 0;
const started: { at: number; texts: number }[] = []; // each request of the last minute, oldest first

// Runs an embedding request once fewer than MAX_IN_FLIGHT are running and its texts fit in
// GEMINI_EMBED_TEXTS_PER_MINUTE with those sent in the last minute.
export async function withEmbeddingLimit<T>(texts: number, request: () => Promise<T>): Promise<T> {
  while (true) {
    while (started.length > 0 && started[0]!.at <= Date.now() - WINDOW_MS) started.shift();
    const textsThisMinute = started.reduce((sum, request) => sum + request.texts, 0);
    if (inFlight < MAX_IN_FLIGHT && textsThisMinute + texts <= settings.geminiEmbedTextsPerMinute) break;
    await sleep(CHECK_EVERY_MS);
  }

  inFlight++;
  started.push({ at: Date.now(), texts });

  try {
    return await request();
  } finally {
    inFlight--;
  }
}
