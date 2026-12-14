import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { requireEnv } from "../../../../database/env.js";
import { readPositiveInteger } from "../settings.js";

describe("readPositiveInteger", () => {
  it("reads a positive integer, and null when unset or blank", () => {
    process.env.TEST_SETTING = " 800 ";
    assert.equal(readPositiveInteger("TEST_SETTING"), 800);
    process.env.TEST_SETTING = "";
    assert.equal(readPositiveInteger("TEST_SETTING"), null);
    delete process.env.TEST_SETTING;
    assert.equal(readPositiveInteger("TEST_SETTING"), null);
  });

  it("names the setting when its value isn't usable, instead of quietly using a default", () => {
    for (const raw of ["abc", "0", "-5", "2.5"]) {
      process.env.TEST_SETTING = raw;
      assert.throws(() => readPositiveInteger("TEST_SETTING"), new RegExp(`TEST_SETTING must be a positive integer, got "${raw}"`));
    }
    delete process.env.TEST_SETTING;
  });
});

describe("requireEnv", () => {
  it("returns the trimmed values in order", () => {
    process.env.TEST_A = " a ";
    process.env.TEST_B = "b";
    try {
      assert.deepEqual(requireEnv("TEST_A", "TEST_B"), ["a", "b"]);
    } finally {
      delete process.env.TEST_A;
      delete process.env.TEST_B;
    }
  });
});
