import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { embedContent } from "../embedWithGemini.js";
import { dailyQuotaUsedUp } from "../../../setup/geminiClient.js";

const embeddings = (count: number) => Response.json({ embeddings: Array.from({ length: count }, () => ({ values: Array(768).fill(0) })) });
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("embedContent", () => {
  it("retries a 503", async () => {
    let calls = 0;
    globalThis.fetch = (async () => (calls++ === 0 ? new Response("overloaded", { status: 503 }) : embeddings(1))) as typeof fetch;
    assert.equal((await embedContent(["nurse"])).length, 1);
    assert.equal(calls, 2);
  });
});

// Runs last: a used-up daily quota is skipped for an hour.
describe("daily quota", () => {
  it("stops embedding after a daily 429, without retrying", async () => {
    let embedCalls = 0;
    globalThis.fetch = (async () => {
      embedCalls++;
      const quotaId = "EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier";
      return Response.json({ error: { code: 429, details: [{ violations: [{ quotaId }] }] } }, { status: 429 });
    }) as typeof fetch;
    const warn = console.warn;
    console.warn = () => {};
    try {
      await assert.rejects(embedContent(["nurse"]), dailyQuotaUsedUp);
    } finally {
      console.warn = warn;
    }
    assert.equal(embedCalls, 1);
    await assert.rejects(embedContent(["doctor"]), dailyQuotaUsedUp);
    assert.equal(embedCalls, 1); // the second call never reached Gemini
  });
});
