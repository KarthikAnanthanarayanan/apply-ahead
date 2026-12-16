import { settings } from "../../../../../../database/env.js";

const MAX_IN_FLIGHT = 12;
const WINDOW_MS = 60_000; // the per-minute limit's minute

let inFlight = 0;
const started: { at: number; texts: number }[] = []; // each request of the last minute, oldest first
const waiters: (() => void)[] = []; // requests waiting for room

// Runs an embedding request once fewer than MAX_IN_FLIGHT are running and its texts fit in
// GEMINI_EMBED_TEXTS_PER_MINUTE with those sent in the last minute.
export async function withEmbedContentLimit<T>(texts: number, request: () => Promise<T>): Promise<T> {
  while (true) {
    while (started.length > 0 && started[0]!.at <= Date.now() - WINDOW_MS) started.shift();
    const textsThisMinute = started.reduce((sum, request) => sum + request.texts, 0);
    if (inFlight < MAX_IN_FLIGHT && textsThisMinute + texts <= settings.geminiEmbedTextsPerMinute) break;
    // Wait until a request finishes or, when the minute is full, its oldest start leaves the window; then check again.
    await new Promise<void>((resume) => {
      waiters.push(resume);
      if (textsThisMinute + texts > settings.geminiEmbedTextsPerMinute) setTimeout(resume, started[0]!.at + WINDOW_MS - Date.now());
    });
  }

  inFlight++;
  started.push({ at: Date.now(), texts });

  try {
    return await request();
  } finally {
    inFlight--;
    for (const resume of waiters.splice(0)) resume();
  }
}
