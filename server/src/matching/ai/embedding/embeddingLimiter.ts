import { setTimeout as sleep } from "node:timers/promises";
import { settings } from "../../../../../database/env.js";

let inFlight = 0;
const started: { at: number; texts: number }[] = []; // each request of the last minute, oldest first

// Runs an embedding request once fewer than 12 are running and its texts fit in GEMINI_EMBED_TEXTS_PER_MINUTE with
// those sent in the last minute.
export async function withEmbeddingLimit<T>(texts: number, request: () => Promise<T>): Promise<T> {
  while (true) {
    while (started.length > 0 && started[0]!.at <= Date.now() - 60_000) started.shift();
    const textsThisMinute = started.reduce((sum, request) => sum + request.texts, 0);
    if (inFlight < 12 && textsThisMinute + texts <= settings.geminiEmbedTextsPerMinute) break;
    await sleep(100);
  }

  inFlight++;
  started.push({ at: Date.now(), texts });

  try {
    return await request();
  } finally {
    inFlight--;
  }
}
