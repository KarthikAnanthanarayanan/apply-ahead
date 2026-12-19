import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertLocalUrls, assertProductionUrls, isLocalUrl } from "../frontend.js";

describe("isLocalUrl", () => {
  it("accepts only 127.0.0.1 and localhost", () => {
    assert.equal(isLocalUrl("http://127.0.0.1:54321"), true);
    assert.equal(isLocalUrl("http://localhost:3001"), true);
    assert.equal(isLocalUrl("https://abcd.supabase.co"), false);
    assert.equal(isLocalUrl("http://localhost.example.com"), false);
    assert.equal(isLocalUrl(""), false);
  });
});

describe("assertLocalUrls", () => {
  it("passes local URLs and unset optional ones", () => {
    assert.doesNotThrow(() => assertLocalUrls("vite", { VITE_SUPABASE_URL: "http://127.0.0.1:54321", VITE_API_URL: undefined }));
  });

  it("names a remote URL and a missing required one", () => {
    assert.throws(() => assertLocalUrls("vite", { VITE_SUPABASE_URL: undefined, VITE_API_URL: "https://api.example.com" }), {
      message: /^Refusing to start vite: VITE_SUPABASE_URL isn't set; VITE_API_URL is https:\/\/api\.example\.com\./,
    });
  });

  it("rejects a remote URL in every setting it checks", () => {
    for (const name of ["VITE_SUPABASE_URL", "VITE_API_URL", "API_PROXY_TARGET", "SUPABASE_URL", "DATABASE_URL", "E2E_BASE_URL"]) {
      assert.throws(
        () => assertLocalUrls("vite", { VITE_SUPABASE_URL: "http://127.0.0.1:54321", [name]: "https://remote.example.com" }),
        (error: Error) => error.message.startsWith(`Refusing to start vite: ${name} is https://remote.example.com. `),
      );
    }
  });
});

describe("assertProductionUrls", () => {
  const env = {
    VITE_SUPABASE_URL: "https://abcd.supabase.co",
    VITE_SUPABASE_ANON_KEY: "anon-key",
    VITE_API_URL: "https://api.example.com",
    VITE_SITE_URL: "https://example.com",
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

  it("passes when everything is set and every URL is https and remote", () => {
    assert.doesNotThrow(() => assertProductionUrls(env));
  });

  it("names every setting that's unset or blank", () => {
    const unset = Object.keys(env).map((name) => `${name} isn't set`);
    assert.throws(
      () => assertProductionUrls({ VITE_API_URL: " " }),
      (error: Error) => error.message.startsWith(`Refusing to build for production: ${unset.join("; ")}. `),
    );
  });

  it("rejects a URL that's http, local or unparsable", () => {
    for (const url of ["http://api.example.com", "https://localhost:3001", "https://127.0.0.1", "api.example.com"]) {
      assert.throws(
        () => assertProductionUrls({ ...env, VITE_API_URL: url }),
        (error: Error) => error.message.startsWith(`Refusing to build for production: VITE_API_URL is ${url}. `),
      );
    }
  });

  it("rejects a local or unparsable database without printing its password", () => {
    for (const url of ["postgresql://user:secret@localhost:5432/postgres", "postgresql://user:secret@127.0.0.1/postgres", "user:secret"]) {
      assert.throws(
        () => assertProductionUrls({ ...env, DATABASE_URL: url }),
        (error: Error) =>
          error.message.includes("DATABASE_URL is local or isn't a valid URL") &&
          !error.message.includes("secret@") &&
          !error.message.includes(":secret"),
      );
    }
  });
});
