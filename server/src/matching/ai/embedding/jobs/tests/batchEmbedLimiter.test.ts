import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { withBatchEmbedLimit } from "../batchEmbedLimiter.js";
import { settings } from "../../../../../../../database/env.js";

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

describe("withBatchEmbedLimit", () => {
  it("starts a batch only once its tokens fit with those of the batches still running", async () => {
    settings.geminiBatchEnqueuedTokens = 100;
    const started: string[] = [];
    let finishA!: () => void;
    const a = withBatchEmbedLimit(60, async () => {
      started.push("a");
      await new Promise<void>((resolve) => (finishA = resolve));
    });
    const b = withBatchEmbedLimit(60, async () => started.push("b"));
    for (let i = 0; i < 5; i++) await nextTurn();
    assert.deepEqual(started, ["a"]);
    finishA();
    await Promise.all([a, b]);
    assert.deepEqual(started, ["a", "b"]);
  });
});
