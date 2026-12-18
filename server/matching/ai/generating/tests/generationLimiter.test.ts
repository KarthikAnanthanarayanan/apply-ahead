import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { withGenerationLimit } from "../generationLimiter.js";
import { settings } from "../../../../../project/env/server.js";

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

describe("withGenerationLimit", () => {
  it("keeps 50 requests at once within the in-flight and per-minute limits", { timeout: 5_000 }, async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
    settings.geminiGenerateMaxInFlight = 10;
    settings.geminiGenerateRequestsPerMinute = 30;
    let started = 0;
    let inFlight = 0;
    let mostInFlight = 0;
    const runs = Array.from({ length: 50 }, () =>
      withGenerationLimit(async () => {
        started++;
        mostInFlight = Math.max(mostInFlight, ++inFlight);
        await nextTurn();
        inFlight--;
      }),
    );
    for (let i = 0; i < 20; i++) await nextTurn();
    assert.equal(started, 30);
    mock.timers.tick(60_000);
    await Promise.all(runs);
    mock.timers.reset();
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
