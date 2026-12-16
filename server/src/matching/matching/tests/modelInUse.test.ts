import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FEATURES, MODEL } from "../matchFormula.js";
import { modelFrom, WEIGHT_COLUMNS, type MatchModelRow } from "../modelInUse.js";

const saved = (over: Partial<MatchModelRow> = {}) =>
  ({
    version: MODEL.version + 1,
    trained_at: "2026-12-07T15:00:00.000Z",
    starting_point: -20,
    ...Object.fromEntries(FEATURES.map((feature, i) => [WEIGHT_COLUMNS[feature], i / 10])),
    ...over,
  }) as MatchModelRow;

describe("modelFrom", () => {
  it("is MODEL while no newer one is saved", () => {
    assert.equal(modelFrom(null), MODEL);
    assert.equal(modelFrom(saved({ version: MODEL.version })), MODEL);
    assert.equal(modelFrom(saved({ version: MODEL.version - 1 })), MODEL);
  });

  it("takes a newer saved model's version, training time, starting point and weights, keeping the rest of MODEL", () => {
    assert.deepEqual(modelFrom(saved()), {
      ...MODEL,
      version: MODEL.version + 1,
      trained: "2026-12-07T15:00:00.000Z",
      startingPoint: -20,
      weights: { roleMatch: 0, resumeFitVsYourAverage: 0.1, titleMatch: 0.2, notYourLevel: 0.3 },
    });
  });
});
