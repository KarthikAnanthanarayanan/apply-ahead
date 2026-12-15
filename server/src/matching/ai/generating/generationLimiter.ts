import { setTimeout as sleep } from "node:timers/promises";
import { settings } from "../../../../../database/env.js";

const WINDOW_MS = 60_000; // the per-minute limit's minute
const CHECK_EVERY_MS = 100; // how often a waiting request checks for room

let inFlight = 0;
const startTimes: number[] = []; // when each request of the last minute started, oldest first

// Runs a generation request once fewer than GEMINI_GENERATE_MAX_IN_FLIGHT are running and fewer than GEMINI_GENERATE_REQUESTS_PER_MINUTE started in the last minute
export async function withGenerationLimit<T>(request: () => Promise<T>): Promise<T> {
  while (true) {
    while (startTimes.length > 0 && startTimes[0]! <= Date.now() - WINDOW_MS) startTimes.shift(); // remove start-times older then a min
    if (inFlight < settings.geminiGenerateMaxInFlight && startTimes.length < settings.geminiGenerateRequestsPerMinute) break;
    await sleep(CHECK_EVERY_MS);
  }

  inFlight++;
  startTimes.push(Date.now());

  try {
    return await request();
  } finally {
    inFlight--;
  }
}
