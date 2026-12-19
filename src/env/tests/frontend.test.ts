import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertLocalUrls, isLocalUrl } from "../frontend.js";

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
    assert.doesNotThrow(() =>
      assertLocalUrls(
        { VITE_SUPABASE_URL: "http://127.0.0.1:54321", VITE_API_URL: undefined },
        { required: ["VITE_SUPABASE_URL"], context: "vite" },
      ),
    );
  });

  it("names a remote URL and a missing required one", () => {
    assert.throws(
      () =>
        assertLocalUrls(
          { VITE_SUPABASE_URL: undefined, VITE_API_URL: "https://api.example.com" },
          { required: ["VITE_SUPABASE_URL"], context: "vite" },
        ),
      { message: /^Refusing to start vite: VITE_SUPABASE_URL isn't set; VITE_API_URL is https:\/\/api\.example\.com\./ },
    );
  });
});
