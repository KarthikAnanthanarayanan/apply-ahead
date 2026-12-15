import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it, mock } from "node:test";
import { withEmbeddingLimit } from "../embeddingLimiter.js";
import { settings } from "../../../../../../database/env.js";

describe("withEmbeddingLimit", () => {
  it("counts each request's texts against the per-minute limit", async () => {
    settings.geminiEmbedTextsPerMinute = 100;
    const started: string[] = [];
    const runs = ["a", "b"].map((name) => withEmbeddingLimit(60, async () => started.push(name)));
    await sleep(300);
    assert.deepEqual(started, ["a"]);
    const now = Date.now();
    mock.method(Date, "now", () => now + 60_000);
    await Promise.all(runs);
    mock.restoreAll();
    assert.deepEqual(started, ["a", "b"]);
  });
});
