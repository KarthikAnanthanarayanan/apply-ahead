import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertLocalSettings, assertProductionSettings, readPositiveInteger, requireEnv } from "../server.js";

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

describe("assertLocalSettings", () => {
  it("passes when both URLs are unset, blank or local", () => {
    assert.doesNotThrow(() => assertLocalSettings({ DATABASE_URL: " " }));
    assert.doesNotThrow(() =>
      assertLocalSettings({ SUPABASE_URL: "http://127.0.0.1:54321", DATABASE_URL: "postgresql://user:secret@localhost:54322/postgres" }),
    );
    assert.doesNotThrow(() => assertLocalSettings({ DATABASE_URL: "postgresql://user:secret@localhost/postgres?host=127.0.0.1" }));
  });

  it("names every remote URL", () => {
    assert.throws(
      () =>
        assertLocalSettings({ SUPABASE_URL: "https://abcd.supabase.co", DATABASE_URL: "postgresql://user:secret@db.example.com/postgres" }),
      { message: /^Refusing to start locally: SUPABASE_URL is https:\/\/abcd\.supabase\.co; DATABASE_URL isn't local\./ },
    );
  });

  it("rejects a database that's remote by ?host= or PGHOST, hostless or unparsable, without printing its password", () => {
    for (const env of [
      { DATABASE_URL: "postgresql://user:secret@localhost/postgres?host=db.example.com" },
      { DATABASE_URL: "postgresql:///postgres?password=secret", PGHOST: "db.example.com" },
      { DATABASE_URL: "postgresql:///postgres?password=secret" },
      { DATABASE_URL: "user:secret" },
    ]) {
      assert.throws(
        () => assertLocalSettings(env),
        (error: Error) =>
          error.message.startsWith("Refusing to start locally: DATABASE_URL isn't local. ") &&
          !error.message.includes("secret@") &&
          !error.message.includes("=secret") &&
          !error.message.includes(":secret"),
      );
    }
  });
});

describe("assertProductionSettings", () => {
  const env = {
    SUPABASE_URL: "https://abcd.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "key",
    SUPABASE_JWT_KEYS: "{}",
    DATABASE_URL: "postgresql://user:secret@db.example.com:5432/postgres",
    CORS_ORIGINS: "https://example.com",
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
    for (const url of ["http://abcd.supabase.co", "http://127.0.0.1:54321", "https://localhost:54321", "abcd.supabase.co"]) {
      assert.throws(
        () => assertProductionSettings({ ...env, SUPABASE_URL: url }),
        (error: Error) => error.message.startsWith(`Refusing to start in production: SUPABASE_URL is ${url}. `),
      );
    }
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
          error.message.includes(": DATABASE_URL is local or isn't a valid URL. ") &&
          !error.message.includes("secret@") &&
          !error.message.includes("password"),
      );
    }
  });
});
