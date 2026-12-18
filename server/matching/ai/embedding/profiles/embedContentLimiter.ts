import { settings } from "../../../../../project/env/server.js";

const WINDOW_MS = 60_000; // the per-minute limit's minute
const MAX_IN_FLIGHT = 12;

let inFlight = 0;
const startTimes: number[] = []; // when each text of the last minute was sent, oldest first
const waiters: (() => void)[] = []; // requests waiting for room

// Runs an embedding request once fewer than MAX_IN_FLIGHT are running and its texts fit in GEMINI_EMBED_TEXTS_PER_MINUTE
export async function withEmbedContentLimit<T>(texts: number, request: () => Promise<T>): Promise<T> {
  while (true) {
    while (startTimes.length > 0 && startTimes[0]! <= Date.now() - WINDOW_MS) startTimes.shift(); // remove start-times older than a min

    if (inFlight < MAX_IN_FLIGHT && startTimes.length + texts <= settings.geminiEmbedTextsPerMinute) {
      break;
    } else {
      // Wait until a request finishes or, when the minute is full, its oldest start leaves the window; then check again.
      await new Promise<void>((resume) => {
        waiters.push(resume);
        if (startTimes.length > 0 && startTimes.length + texts > settings.geminiEmbedTextsPerMinute) {
          setTimeout(resume, startTimes[0]! + WINDOW_MS - Date.now()); // slightly into the future
        }
      });
    }
  }

  inFlight++;
  const now = Date.now();
  for (let i = 0; i < texts; i++) startTimes.push(now); // one start per text

  try {
    return await request();
  } finally {
    inFlight--;
    for (const resume of waiters.splice(0)) resume(); // wake everyone to go to the top of the while loop
  }
}
