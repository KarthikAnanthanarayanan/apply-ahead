import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { withEmbedContentLimit } from "../embedContentLimiter.js";
import { settings } from "../../../../../../project/env/server.js";

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

describe("withEmbedContentLimit", () => {
  it("counts each request's texts against the per-minute limit", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
    settings.geminiEmbedTextsPerMinute = 100;
    const started: string[] = [];
    const runs = ["a", "b"].map((name) => withEmbedContentLimit(60, async () => started.push(name)));
    for (let i = 0; i < 5; i++) await nextTurn();
    assert.deepEqual(started, ["a"]);
    mock.timers.tick(60_000);
    await Promise.all(runs);
    mock.timers.reset();
    assert.deepEqual(started, ["a", "b"]);
  });
});
