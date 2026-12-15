import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { generateContent } from "../generate.js";
import { GeminiRefusedError } from "../../setup/geminiClient.js";
import { settings } from "../../../../../../database/env.js";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

settings.geminiModel = "primary-model";
settings.geminiFallbackModel = "fallback-model";

const answer = () => Response.json({ candidates: [{ content: { parts: [{ text: "[]" }] } }] });
// A 429 as Gemini sends it, naming the quota that was hit and how long to wait.
const tooMany = (quotaId: string, retryDelay = "0s") =>
  new Response(JSON.stringify({ error: { code: 429, details: [{ violations: [{ quotaId }] }, { retryDelay }] } }), { status: 429 });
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

describe("generateContent", () => {
  it("abandons a request Gemini never answers", async () => {
    const timeoutMs = settings.geminiRequestTimeoutMs;
    settings.geminiRequestTimeoutMs = 50;
    try {
      globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
      await assert.rejects(generateContent({ contents: "hi" }), { name: "TimeoutError" });
    } finally {
      settings.geminiRequestTimeoutMs = timeoutMs;
    }
  });

  it("retries a 503 on the same model", async () => {
    let overloaded = 0;
    const models = byModel({ "primary-model": () => (overloaded++ === 0 ? new Response("overloaded", { status: 503 }) : answer()) });
    assert.equal((await generateContent({ contents: "hi" })).text, "[]");
    assert.deepEqual(models, ["primary-model", "primary-model"]);
  });

  it("retries a 429 on the same model, after the wait Gemini asks for", async () => {
    let refused = 0;
    const models = byModel({ "primary-model": () => (refused++ === 0 ? tooMany(PER_MINUTE, "1.5s") : answer()) });
    const started = Date.now();
    assert.equal((await generateContent({ contents: "hi" })).text, "[]");
    assert.ok(Date.now() - started >= 1_500);
    assert.deepEqual(models, ["primary-model", "primary-model"]);
  });

  it("doesn't retry other errors", async () => {
    const models = byModel({ "primary-model": () => Response.json({ error: { code: 400, message: "bad" } }, { status: 400 }) });
    await assert.rejects(generateContent({ contents: "hi" }));
    assert.deepEqual(models, ["primary-model"]);
  });

  it("asks the fallback model once the primary has refused 3 times", async () => {
    const models = byModel({ "primary-model": () => tooMany(PER_MINUTE), "fallback-model": answer });
    assert.equal((await generateContent({ contents: "hi" })).text, "[]");
    assert.deepEqual(models, ["primary-model", "primary-model", "primary-model", "fallback-model"]);
  });

  it("fails with GeminiRefusedError when every model keeps refusing", async () => {
    settings.geminiFallbackModel = null;
    try {
      const models = byModel({ "primary-model": () => new Response("overloaded", { status: 503 }) });
      await assert.rejects(generateContent({ contents: "hi" }), (err) => err instanceof GeminiRefusedError && !err.daily);
      assert.deepEqual(models, ["primary-model", "primary-model", "primary-model"]);
    } finally {
      settings.geminiFallbackModel = "fallback-model";
    }
  });
});

// Runs last: a used-up daily quota is skipped for an hour.
describe("daily quota", () => {
  it("skips a model for an hour after its daily 429, without retrying it, and asks the fallback", async () => {
    const models = byModel({ "primary-model": () => tooMany(PER_DAY), "fallback-model": answer });
    await quietly(() => generateContent({ contents: "hi" }));
    await quietly(() => generateContent({ contents: "again" }));
    assert.deepEqual(models, ["primary-model", "fallback-model", "fallback-model"]);
    const now = Date.now();
    mock.method(Date, "now", () => now + 60 * 60_000 + 1);
    await quietly(() => generateContent({ contents: "an hour later" }));
    assert.deepEqual(models, ["primary-model", "fallback-model", "fallback-model", "primary-model", "fallback-model"]);
  });

  it("stops generation once every model's daily quota is used up", async () => {
    const models = byModel({ "primary-model": answer, "fallback-model": () => tooMany(PER_DAY) });
    await assert.rejects(
      quietly(() => generateContent({ contents: "hi" })),
      (err) => err instanceof GeminiRefusedError && err.daily,
    );
    await assert.rejects(generateContent({ contents: "again" }), GeminiRefusedError);
    assert.deepEqual(models, ["fallback-model"]);
  });
});

const SRC = path.resolve(import.meta.dirname, "../../../..");
const AI = path.resolve(import.meta.dirname, "../..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "tests" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

describe("Gemini pacing", () => {
  it("is left to the Gemini client: no module that sends Gemini requests waits between them itself", () => {
    const sendsGemini = sourceFiles(SRC).filter(
      (file) => !file.startsWith(AI) && /\/generating\/generate\.js"/.test(readFileSync(file, "utf8")),
    );
    assert.ok(sendsGemini.length > 0);
    const pacedOwn = sendsGemini.filter((file) => /node:timers\/promises|\bsetTimeout\(/.test(readFileSync(file, "utf8")));
    assert.deepEqual(
      pacedOwn.map((file) => path.relative(SRC, file)),
      [],
    );
  });
});
