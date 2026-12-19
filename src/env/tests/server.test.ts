import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertProductionSettings, readPositiveInteger, requireEnv } from "../server.js";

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

describe("assertProductionSettings", () => {
  const env = {
    SUPABASE_URL: "https://abcd.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "key",
    SUPABASE_JWT_KEYS: "{}",
    DATABASE_URL: "postgresql://user:secret@db.example.com:5432/postgres",
    GEMINI_API_KEY: "key",
    GEMINI_MODEL: "model",
    PROSPLE_CLIENT_ID: "id",
    PROSPLE_CLIENT_SECRET: "secret",
  };

  it("passes when everything is set and both URLs are remote", () => {
    assert.doesNotThrow(() => assertProductionSettings(env));
  });

  it("names every setting that's unset or blank", () => {
    assert.throws(
      () => assertProductionSettings({ DATABASE_URL: " " }),
      (error: Error) => Object.keys(env).every((name) => error.message.includes(`${name} isn't set`)),
    );
  });

  it("rejects a Supabase URL that's http, local or unparsable", () => {
    assert.throws(() => assertProductionSettings({ ...env, SUPABASE_URL: "http://abcd.supabase.co" }), /SUPABASE_URL isn't https/);
    assert.throws(
      () => assertProductionSettings({ ...env, SUPABASE_URL: "http://127.0.0.1:54321" }),
      /SUPABASE_URL points at this machine/,
    );
    assert.throws(() => assertProductionSettings({ ...env, SUPABASE_URL: "abcd.supabase.co" }), /SUPABASE_URL isn't a URL with a host/);
  });

  it("rejects a local or hostless database without printing its password", () => {
    for (const url of [
      "postgresql://user:secret@localhost:5432/postgres",
      "postgresql://user:secret@db.example.com/postgres?host=127.0.0.1",
      "postgresql:///postgres?password=secret",
    ]) {
      assert.throws(
        () => assertProductionSettings({ ...env, DATABASE_URL: url }),
        (error: Error) =>
          /: DATABASE_URL (points at this machine|isn't a URL with a host)\./.test(error.message) &&
          !error.message.includes("secret@") &&
          !error.message.includes("password"),
      );
    }
  });
});
