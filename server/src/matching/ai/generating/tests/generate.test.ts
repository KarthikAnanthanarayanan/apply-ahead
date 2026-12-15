import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { z } from "zod";

process.env.GEMINI_REQUEST_TIMEOUT_MS = "50"; // read once, when the client is made, so set before importing it
const { generateStructured } = await import("../generate.js");
const { dailyQuotaUsedUp } = await import("../../setup/geminiClient.js");
const { settings } = await import("../../../../../../database/env.js");

settings.geminiModel = "primary-model";
const ask = (contents: string) => generateStructured(z.array(z.number()), "Answer with numbers.", contents);

const answer =
  (text = "[1]") =>
  () =>
    Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
// A 429 as Gemini sends it, naming the quota that was hit and how long to wait.
const tooMany = (quotaId: string, retryDelay = "0s") =>
  Response.json({ error: { code: 429, details: [{ violations: [{ quotaId }] }, { retryDelay }] } }, { status: 429 });
const PER_MINUTE = "GenerateRequestsPerMinutePerProjectPerModel";
const PER_DAY = "GenerateRequestsPerDayPerProjectPerModel";
// Answers each request by the model in its URL, recording which model each went to.
const byModel = (answers: Record<string, () => Response>) => {
  const models: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const model = String(input).match(/models\/([^:]+):/)![1]!;
    models.push(model);
    return answers[model]!();
  }) as typeof fetch;
  return models;
};
const quietly = async <T>(run: () => Promise<T>): Promise<T> => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await run();
  } finally {
    console.warn = warn;
  }
};
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
});

describe("generateStructured", () => {
  it("abandons a request Gemini never answers", async () => {
    globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
    await assert.rejects(ask("hi"), { name: "AbortError" });
  });

  it("retries a 503 on the same model", async () => {
    let overloaded = 0;
    const models = byModel({ "primary-model": () => (overloaded++ === 0 ? new Response("overloaded", { status: 503 }) : answer()()) });
    assert.deepEqual(await ask("hi"), [1]);
    assert.deepEqual(models, ["primary-model", "primary-model"]);
  });

  it("retries a 429 on the same model, after the wait Gemini asks for", async () => {
    let refused = 0;
    const models = byModel({ "primary-model": () => (refused++ === 0 ? tooMany(PER_MINUTE, "1.5s") : answer()()) });
    const started = Date.now();
    assert.deepEqual(await ask("hi"), [1]);
    assert.ok(Date.now() - started >= 1_500);
    assert.deepEqual(models, ["primary-model", "primary-model"]);
  });

  it("doesn't retry other errors", async () => {
    const models = byModel({ "primary-model": () => Response.json({ error: { code: 400, message: "bad" } }, { status: 400 }) });
    await assert.rejects(ask("hi"));
    assert.deepEqual(models, ["primary-model"]);
  });

  it("fails with a clear error when the model keeps refusing", async () => {
    const models = byModel({ "primary-model": () => new Response("overloaded", { status: 503 }) });
    await assert.rejects(ask("hi"), /Gemini refused the request on primary-model: .*503/);
    assert.deepEqual(models, ["primary-model", "primary-model", "primary-model"]);
  });
});

// Runs last: a used-up daily quota is skipped for an hour.
describe("daily quota", () => {
  it("stops generation after a daily 429, without retrying, and tries again an hour later", async () => {
    const models = byModel({ "primary-model": () => tooMany(PER_DAY) });
    await assert.rejects(
      quietly(() => ask("hi")),
      dailyQuotaUsedUp,
    );
    await assert.rejects(ask("again"), dailyQuotaUsedUp);
    assert.deepEqual(models, ["primary-model"]);
    const now = Date.now();
    mock.method(Date, "now", () => now + 60 * 60_000 + 1);
    await assert.rejects(
      quietly(() => ask("an hour later")),
      dailyQuotaUsedUp,
    );
    assert.deepEqual(models, ["primary-model", "primary-model"]);
  });
});
