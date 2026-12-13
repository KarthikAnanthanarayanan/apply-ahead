import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { generateContent, FairLine, type Requester } from "../generate.js";
import { GeminiDailyQuotaError, GeminiRefusedError } from "../gemini.js";
import { settings } from "../../shared/env.js";
import { setTimeout as sleep } from "node:timers/promises";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

settings.geminiModel = "primary-model";
settings.geminiFallbackModel = "fallback-model";

const answer = () => Response.json({ candidates: [{ content: { parts: [{ text: "[]" }] } }] });
// A 429 as Gemini sends it, naming the quota that was hit and how long to wait.
const tooMany = (quotaId: string, retryDelay = "0s") =>
  new Response(
    JSON.stringify({
      error: {
        code: 429,
        details: [{ violations: [{ quotaId }] }, { retryDelay }],
      },
    }),
    {
      status: 429,
    },
  );
const PER_MINUTE = "GenerateRequestsPerMinutePerProjectPerModel";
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
});

describe("generateContent", () => {
  it("abandons a request Gemini never answers, freeing its slot for the next one", async () => {
    const timeoutMs = settings.geminiRequestTimeoutMs;
    settings.geminiRequestTimeoutMs = 50;
    try {
      globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
      // More than every slot at once: each must give up rather than wait forever.
      const results = await Promise.allSettled([1, 2, 3, 4].map(() => generateContent({ contents: "hi" })));
      assert.deepEqual(
        results.map((r) => r.status),
        ["rejected", "rejected", "rejected", "rejected"],
      );
      globalThis.fetch = (async () => answer()) as typeof fetch;
      assert.equal((await generateContent({ contents: "hi" })).text, "[]");
    } finally {
      settings.geminiRequestTimeoutMs = timeoutMs;
    }
  });

  it("retries a 503 on the same model with backoff (an overloaded model isn't failed over) and returns the answer", async () => {
    let overloaded = 0;
    const models = byModel({
      "primary-model": () => (overloaded++ === 0 ? new Response("overloaded", { status: 503 }) : answer()),
      "fallback-model": answer,
    });
    assert.equal((await generateContent({ contents: "hi" })).text, "[]");
    assert.deepEqual(models, ["primary-model", "primary-model"]);
  });

  it("retries a per-minute 429 once on the same model", async () => {
    let refused = 0;
    const models = byModel({ "primary-model": () => (refused++ === 0 ? tooMany(PER_MINUTE) : answer()) });
    assert.equal((await generateContent({ contents: "hi" })).text, "[]");
    assert.deepEqual(models, ["primary-model", "primary-model"]);
  });

  it("doesn't retry other errors", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ error: { code: 400, message: "bad" } }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    await assert.rejects(generateContent({ contents: "hi" }));
    assert.equal(calls, 1);
  });
});

describe("failing over on a 429", () => {
  it("asks the fallback model once the quick retry is refused too", async () => {
    const models = byModel({ "primary-model": () => tooMany(PER_MINUTE), "fallback-model": answer });
    assert.equal((await quietly(() => generateContent({ contents: "hi" }))).text, "[]");
    assert.deepEqual(models, ["primary-model", "primary-model", "fallback-model"]);
  });

  it("goes to the fallback model at once when Gemini asks for a long wait, instead of waiting", async () => {
    const models = byModel({ "primary-model": () => tooMany(PER_MINUTE, "40s"), "fallback-model": answer });
    const started = Date.now();
    await quietly(() => generateContent({ contents: "hi" }));
    assert.deepEqual(models, ["primary-model", "fallback-model"]);
    assert.ok(Date.now() - started < 1_000);
  });

  it("fails with GeminiRefusedError when the fallback refuses too", async () => {
    const models = byModel({ "primary-model": () => tooMany(PER_MINUTE), "fallback-model": () => tooMany(PER_MINUTE) });
    await assert.rejects(
      quietly(() => generateContent({ contents: "hi" })),
      (err) => err instanceof GeminiRefusedError && err.models.join() === "primary-model,fallback-model",
    );
    assert.deepEqual(models, ["primary-model", "primary-model", "fallback-model", "fallback-model"]);
  });

  it("has no fallback when GEMINI_FALLBACK_MODEL is none", async () => {
    settings.geminiFallbackModel = null;
    try {
      const models = byModel({ "primary-model": () => tooMany(PER_MINUTE) });
      await assert.rejects(generateContent({ contents: "hi" }), GeminiRefusedError);
      assert.deepEqual(models, ["primary-model", "primary-model"]);
    } finally {
      settings.geminiFallbackModel = "fallback-model";
    }
  });
});

describe("background generation", () => {
  it("has no daily budget of its own: background work generates as often as on demand", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return answer();
    }) as typeof fetch;
    await Promise.all(Array.from({ length: 20 }, () => generateContent({ contents: "hi" })));
    assert.equal(calls, 20);
  });
});

// Runs last: the client remembers a used-up quota for the rest of the day.
describe("daily quota", () => {
  const PER_DAY = "GenerateRequestsPerDayPerProjectPerModel";

  it("skips a model for the day after its daily 429, without retrying it, and asks the fallback", async () => {
    const models = byModel({ "primary-model": () => tooMany(PER_DAY), "fallback-model": answer });
    await quietly(() => generateContent({ contents: "hi" }));
    await quietly(() => generateContent({ contents: "again" }));
    assert.deepEqual(models, ["primary-model", "fallback-model", "fallback-model"]);
  });

  it("stops generation for the day once every model's daily quota is used up", async () => {
    const models = byModel({ "primary-model": answer, "fallback-model": () => tooMany(PER_DAY) });
    await assert.rejects(
      quietly(() => generateContent({ contents: "hi" })),
      (err) => err instanceof GeminiDailyQuotaError && err.work === "generation",
    );
    await assert.rejects(
      quietly(() => generateContent({ contents: "again" })),
      GeminiDailyQuotaError,
    );
    assert.deepEqual(models, ["fallback-model"]);
    await assert.rejects(
      quietly(() => generateContent({ contents: "on demand" })),
      GeminiDailyQuotaError,
    );
  });
});

// Requests that finish only when the test says so, recording the order they started in.
class Harness {
  readonly started: string[] = [];
  readonly finishers = new Map<string, () => void>();
  readonly line: FairLine;

  constructor(maxInFlight: number) {
    this.line = new FairLine(() => ({ maxInFlight, perWindow: 1_000 }));
  }

  send(name: string, requester: Requester) {
    return this.line.run(
      requester,
      () =>
        new Promise<void>((resolve) => {
          this.started.push(name);
          this.finishers.set(name, resolve);
        }),
    );
  }

  async finish(name: string) {
    this.finishers.get(name)!();
    await sleep(0);
  }
}

describe("FairLine", () => {
  it("sends one request per user at a time, letting other users' go meanwhile", async () => {
    const h = new Harness(3);
    const done = [h.send("a1", { key: "a" }), h.send("a2", { key: "a" }), h.send("b1", { key: "b" })];
    await sleep(0);
    assert.deepEqual(h.started, ["a1", "b1"]); // a slot is free, but a2 waits for a1
    await h.finish("a1");
    assert.deepEqual(h.started, ["a1", "b1", "a2"]);
    await h.finish("a2");
    await h.finish("b1");
    await Promise.all(done);
  });

  it("sends first tries before retries, and users take turns within each", async () => {
    const h = new Harness(1);
    const done = [
      h.send("x", { key: "x" }), // holds the only slot while the rest arrive
      h.send("a-retry", { key: "a", again: true }),
      h.send("b1", { key: "b" }),
      h.send("b2", { key: "b" }),
      h.send("a1", { key: "a" }),
      h.send("c1", { key: "c" }),
      h.send("c-retry", { key: "c", again: true }),
    ];
    await sleep(0);
    for (const name of ["x", "b1", "a1", "c1", "b2", "a-retry", "c-retry"]) await h.finish(name);
    await Promise.all(done);
    // b's second waits behind a's and c's first; the retries wait behind every first try, a's arrived first.
    assert.deepEqual(h.started, ["x", "b1", "a1", "c1", "b2", "a-retry", "c-retry"]);
  });

  it("frees a request's place when it fails", async () => {
    const line = new FairLine(() => ({ maxInFlight: 1, perWindow: 100 }));
    await assert.rejects(
      line.run({ key: "a" }, async () => Promise.reject(new Error("boom"))),
      /boom/,
    );
    assert.equal(await line.run({ key: "a" }, async () => "next"), "next");
  });
});

const SRC = path.resolve(import.meta.dirname, "../..");
const AI = path.resolve(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "tests" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

describe("Gemini pacing", () => {
  it("is left to the Gemini client: no module that sends Gemini requests waits between them itself", () => {
    const pacedOwn = sourceFiles(SRC)
      .filter((file) => !file.startsWith(AI))
      .filter((file) => {
        const text = readFileSync(file, "utf8");
        const sendsGemini = /from "[./]*(ai\/)?generate\.js"/.test(text);
        return sendsGemini && (/node:timers\/promises/.test(text) || /\bsetTimeout\(/.test(text));
      })
      .map((file) => path.relative(SRC, file));
    assert.deepEqual(pacedOwn, []);
  });
});
