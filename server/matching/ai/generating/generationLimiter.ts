import { settings } from "../../../../project/env/server.js";

const WINDOW_MS = 60_000; // the per-minute limit's minute

let inFlight = 0;
const startTimes: number[] = []; // when each request of the last minute started, oldest first
const waiters: (() => void)[] = []; // requests waiting for room

// Runs a generation request once fewer than GEMINI_GENERATE_MAX_IN_FLIGHT are running and fewer than GEMINI_GENERATE_REQUESTS_PER_MINUTE started in the last minute
export async function withGenerationLimit<T>(request: () => Promise<T>): Promise<T> {
  while (true) {
    while (startTimes.length > 0 && startTimes[0]! <= Date.now() - WINDOW_MS) startTimes.shift(); // remove start-times older then a min

    if (inFlight < settings.geminiGenerateMaxInFlight && startTimes.length < settings.geminiGenerateRequestsPerMinute) {
      break;
    } else {
      // RECHECKER
      // Wait until a request finishes or, when the minute is full, its oldest start leaves the window; then check again.
      await new Promise<void>((resume) => {
        waiters.push(resume);
        if (startTimes.length >= settings.geminiGenerateRequestsPerMinute) {
          setTimeout(resume, startTimes[0]! + WINDOW_MS - Date.now()); // slightly into the future
        }
      });
    }
  }

  inFlight++;
  startTimes.push(Date.now());

  try {
    return await request();
  } finally {
    inFlight--;
    for (const resume of waiters.splice(0)) resume();
  }
}
