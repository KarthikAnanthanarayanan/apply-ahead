import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { baseTitle } from "../titleWithoutLevel.js";

describe("baseTitle", () => {
  it("drops stage and seniority words", () => {
    assert.equal(baseTitle("graduate software engineer"), "software engineer");
    assert.equal(baseTitle("senior software engineer - postgres engine"), "software engineer - postgres engine");
    assert.equal(baseTitle("junior data analyst"), "data analyst");
    assert.equal(baseTitle("software engineering intern"), "software engineering");
    assert.equal(baseTitle("trainee educator | armstrong creek"), "educator | armstrong creek");
  });

  it("tidies what's left: no empty brackets or separators at either end", () => {
    assert.equal(baseTitle("accountant (graduate)"), "accountant");
    assert.equal(baseTitle("senior - marketing manager"), "marketing manager");
  });

  it("keeps words that only contain a stage word, and a title of nothing but stage words whole", () => {
    assert.equal(baseTitle("internal auditor"), "internal auditor");
    assert.equal(baseTitle("seniors lifestyle coordinator"), "seniors lifestyle coordinator");
    assert.equal(baseTitle("graduate"), "graduate");
  });
});
