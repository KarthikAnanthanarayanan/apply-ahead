import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { RateLimiter } from "../rateLimiter.js";

// Lets every request that can start, start and finish.
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

afterEach(() => mock.timers.reset());

describe("RateLimiter", () => {
  it("keeps 50 requests at once within its in-flight and per-minute limits, first come, first served", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const limiter = new RateLimiter(() => ({ maxInFlight: 10, perMinute: 30 }));
    const started: number[] = [];
    let inFlight = 0;
    let mostInFlight = 0;
    const runs = Array.from({ length: 50 }, (_, i) =>
      limiter.run(async () => {
        started.push(i);
        mostInFlight = Math.max(mostInFlight, ++inFlight);
        await new Promise((resolve) => setImmediate(resolve));
        inFlight--;
      }),
    );
    await settle();
    assert.equal(started.length, 30);
    mock.timers.tick(60_000);
    await settle();
    await Promise.all(runs);
    assert.equal(mostInFlight, 10);
    assert.deepEqual(
      started,
      Array.from({ length: 50 }, (_, i) => i),
    );
  });

  it("counts each request's size against the per-minute limit", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const limiter = new RateLimiter(() => ({ maxInFlight: 10, perMinute: 100 }));
    const started: string[] = [];
    const runs = ["a", "b"].map((name) => limiter.run(async () => started.push(name), 60));
    await settle();
    assert.deepEqual(started, ["a"]);
    mock.timers.tick(60_000);
    await Promise.all(runs);
    assert.deepEqual(started, ["a", "b"]);
  });

  it("frees a request's place when it fails", async () => {
    const limiter = new RateLimiter(() => ({ maxInFlight: 1, perMinute: 100 }));
    await assert.rejects(
      limiter.run(async () => Promise.reject(new Error("boom"))),
      /boom/,
    );
    assert.equal(await limiter.run(async () => "next"), "next");
  });
});
