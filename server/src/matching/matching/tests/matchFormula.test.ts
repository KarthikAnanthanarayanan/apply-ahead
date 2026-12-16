import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FEATURES, evidenceTotal, matchScore, type Feature } from "../matchFormula.js";

const zero = Object.fromEntries(FEATURES.map((feature) => [feature, 0])) as Record<Feature, number>;

describe("FEATURES", () => {
  it("scores fit only: no signal about where the job is, its work mode, type, pay, date or company", () => {
    for (const feature of FEATURES) assert.doesNotMatch(feature, /near|state|remote|place|location|type|pay|salary|posted|company/i);
  });
});

describe("evidenceTotal", () => {
  const formula = { startingPoint: -2, weights: { ...zero, roleMatch: 4, resumeFitVsYourAverage: 1, notYourLevel: -3 } };

  it("is the startingPoint plus each weight times its feature", () => {
    assert.equal(evidenceTotal(formula, zero), -2);
    assert.equal(evidenceTotal(formula, { ...zero, roleMatch: 0.5 }), 0);
    assert.equal(evidenceTotal(formula, { ...zero, roleMatch: 1, resumeFitVsYourAverage: 0.5, notYourLevel: 1 }), -2 + 4 + 0.5 - 3);
  });
});

describe("matchScore", () => {
  it("reaches Yours's cutoff of 30 from -1.8586 and 70 at -0.43, 0 far below and 100 far above", () => {
    assert.equal(matchScore(-1.8587), 29);
    assert.equal(matchScore(-1.8586), 30);
    assert.equal(matchScore(-0.43), 70);
    assert.equal(matchScore(-20), 0);
    assert.equal(matchScore(20), 100);
  });

  it("climbs smoothly, keeping jobs in the order of their evidence: no step of a hundredth moves it more than a point", () => {
    const fine = Array.from({ length: 1401 }, (_, i) => -10 + i / 100);
    const exact = fine.map(matchScore);
    for (let i = 1; i < exact.length; i++) {
      const step = exact[i]! - exact[i - 1]!;
      assert.ok(step >= 0 && step <= 1, `${fine[i]}: ${step}`);
    }
  });
});
