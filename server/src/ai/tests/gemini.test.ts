import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isDailyQuota, retryAfterMs, retryDelayMs, checkDailyQuota, useUpDailyQuota, GeminiDailyQuotaError } from "../gemini.js";

// A 429 body naming the quota that was hit, as Gemini sends it.
const quotaBody = (quotaId: string) =>
  JSON.stringify({
    error: { code: 429, details: [{ violations: [{ quotaId }] }] },
  });

describe("isDailyQuota", () => {
  it("tells a daily quota from a per-minute one by its quotaId", () => {
    assert.equal(isDailyQuota(quotaBody("GenerateRequestsPerDayPerProjectPerModel-FreeTier")), true);
    assert.equal(isDailyQuota(quotaBody("EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier")), true);
    assert.equal(isDailyQuota(quotaBody("GenerateRequestsPerMinutePerProjectPerModel-FreeTier")), false);
  });

  it("ignores PerDay anywhere but a quotaId", () => {
    assert.equal(isDailyQuota(JSON.stringify({ error: { message: "PerDay" } })), false);
    assert.equal(isDailyQuota("PerDay, not JSON"), false);
  });
});

describe("retryAfterMs", () => {
  it("reads Gemini's retryDelay in the error body", () => {
    const body = JSON.stringify({
      error: { code: 429, details: [{ retryDelay: "23s" }] },
    });
    assert.equal(retryAfterMs(body), 23_000);
    assert.equal(retryAfterMs("{}"), null);
  });
});

describe("retryDelayMs", () => {
  it("doubles each attempt and never waits less than asked", () => {
    assert.ok(retryDelayMs(1, null) >= 2000 && retryDelayMs(1, null) <= 2500);
    assert.ok(retryDelayMs(3, null) >= 8000);
    assert.equal(retryDelayMs(1, 30_000), 30_000);
    assert.equal(retryDelayMs(1, 60 * 60_000), 5 * 60_000);
  });
});

describe("checkDailyQuota", () => {
  it("lets work go until Google says the daily quota is used up: no budget of our own holds work back", () => {
    assert.doesNotThrow(() => checkDailyQuota("generation"));
  });

  it("refuses all generation until the reset once Google says the daily quota is used up", () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      useUpDailyQuota("generation");
    } finally {
      console.warn = warn;
    }
    assert.throws(
      () => checkDailyQuota("generation"),
      (err) => err instanceof GeminiDailyQuotaError && err.resetsAt > Date.now(),
    );
    assert.doesNotThrow(() => checkDailyQuota("embedding")); // embedding has its own
  });
});
