import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { embedBatchSize, embedContent } from "../embedWithGemini.js";
import { generateContent } from "../../generating/generate.js";
import { GeminiRefusedError } from "../../setup/geminiClient.js";

const answer = () => Response.json({ candidates: [{ content: { parts: [{ text: "[]" }] } }] });
const embeddings = (count: number) => Response.json({ embeddings: Array.from({ length: count }, () => ({ values: Array(768).fill(0) })) });
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("embedBatchSize", () => {
  it("sends embeddings in Gemini's largest batch, 100, in the background too", async () => {
    assert.equal(embedBatchSize(false), 100);
    assert.equal(embedBatchSize(true), 100);
  });
});

describe("embedContent", () => {
  it("retries a 503", async () => {
    let calls = 0;
    globalThis.fetch = (async () => (calls++ === 0 ? new Response("overloaded", { status: 503 }) : embeddings(1))) as typeof fetch;
    assert.equal((await embedContent(["nurse"], false)).length, 1);
    assert.equal(calls, 2);
  });
});

// Runs last: a used-up daily quota is skipped for an hour.
describe("daily quota", () => {
  it("stops embedding after a daily 429, without retrying, and leaves generation working", async () => {
    let embedCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (!String(input).includes("Embed")) return answer();
      embedCalls++;
      const quotaId = "EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier";
      return new Response(JSON.stringify({ error: { code: 429, details: [{ violations: [{ quotaId }] }] } }), { status: 429 });
    }) as typeof fetch;
    const warn = console.warn;
    console.warn = () => {};
    try {
      await assert.rejects(embedContent(["nurse"], false), (err) => err instanceof GeminiRefusedError && err.daily);
    } finally {
      console.warn = warn;
    }
    assert.equal(embedCalls, 1);
    await assert.rejects(embedContent(["doctor"], false), GeminiRefusedError);
    assert.equal(embedCalls, 1); // the second call never reached Gemini
    assert.equal((await generateContent({ contents: "hi" })).text, "[]");
  });
});
