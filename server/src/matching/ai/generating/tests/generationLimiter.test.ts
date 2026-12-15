import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it, mock } from "node:test";
import { withGenerationLimit } from "../generationLimiter.js";
import { settings } from "../../../../../../database/env.js";

describe("withGenerationLimit", () => {
  it("keeps 50 requests at once within the in-flight and per-minute limits", async () => {
    settings.geminiGenerateMaxInFlight = 10;
    settings.geminiGenerateRequestsPerMinute = 30;
    let started = 0;
    let inFlight = 0;
    let mostInFlight = 0;
    const runs = Array.from({ length: 50 }, () =>
      withGenerationLimit(async () => {
        started++;
        mostInFlight = Math.max(mostInFlight, ++inFlight);
        await sleep(10);
        inFlight--;
      }),
    );
    await sleep(500);
    assert.equal(started, 30);
    const now = Date.now();
    mock.method(Date, "now", () => now + 60_000);
    await Promise.all(runs);
    mock.restoreAll();
    assert.equal(started, 50);
    assert.equal(mostInFlight, 10);
  });

  it("frees a request's place when it fails", async () => {
    settings.geminiGenerateMaxInFlight = 1;
    await assert.rejects(
      withGenerationLimit(async () => Promise.reject(new Error("boom"))),
      /boom/,
    );
    assert.equal(await withGenerationLimit(async () => "next"), "next");
  });
});
