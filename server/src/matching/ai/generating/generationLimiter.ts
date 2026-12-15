import { setTimeout as sleep } from "node:timers/promises";
import { settings } from "../../../../../database/env.js";

let inFlight = 0;
const startTimes: number[] = []; // when each request of the last minute started, oldest first

// Runs a generation request once fewer than GEMINI_GENERATE_MAX_IN_FLIGHT are running and fewer than GEMINI_GENERATE_REQUESTS_PER_MINUTE started in the last minute
export async function withGenerationLimit<T>(request: () => Promise<T>): Promise<T> {
  while (true) {
    while (startTimes.length > 0 && startTimes[0]! <= Date.now() - 60_000) startTimes.shift();
    if (inFlight < settings.geminiGenerateMaxInFlight && startTimes.length < settings.geminiGenerateRequestsPerMinute) break;
    await sleep(100);
  }

  inFlight++;
  startTimes.push(Date.now());

  try {
    return await request();
  } finally {
    inFlight--;
  }
}
