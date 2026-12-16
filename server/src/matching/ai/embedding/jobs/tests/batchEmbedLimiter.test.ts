import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_TEXTS_IN_FLIGHT, withBatchEmbedLimit } from "../batchEmbedLimiter.js";

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

describe("withBatchEmbedLimit", () => {
  it("starts a batch only once its texts fit with those of the batches still running", async () => {
    const started: string[] = [];
    let finishA!: () => void;
    const a = withBatchEmbedLimit(MAX_TEXTS_IN_FLIGHT - 10, async () => {
      started.push("a");
      await new Promise<void>((resolve) => (finishA = resolve));
    });
    const b = withBatchEmbedLimit(20, async () => started.push("b"));
    const c = withBatchEmbedLimit(10, async () => started.push("c"));
    for (let i = 0; i < 5; i++) await nextTurn();
    assert.deepEqual(started, ["a", "c"]);
    finishA();
    await Promise.all([a, b, c]);
    assert.deepEqual(started, ["a", "c", "b"]);
  });

  it("runs a batch of more than MAX_TEXTS_IN_FLIGHT texts once nothing else is running", async () => {
    assert.equal(await withBatchEmbedLimit(MAX_TEXTS_IN_FLIGHT + 1, async () => "ran"), "ran");
  });
});
