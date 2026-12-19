import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Hono } from "hono";
import { claimsOf, signToken } from "./fakes.js";
import type { ApiEnv } from "../middleware.js";

const { clientAddress, rateLimit, userIdFromToken } = await import("../middleware.js");

const NOW = Date.now();
const VALID = claimsOf("alice");
const theirs = generateKeyPairSync("ec", { namedCurve: "P-256" });

describe("userIdFromToken", () => {
  it("returns the user of a token signed with Supabase's key, without asking Supabase", async () => {
    assert.equal(await userIdFromToken(signToken(VALID)), "alice");
  });

  it("returns null for a token signed with another key, of an unknown key id, tampered with or not a JWT", async () => {
    assert.equal(await userIdFromToken(signToken(VALID, { key: theirs.privateKey })), null);
    assert.equal(await userIdFromToken(signToken(VALID, { kid: "k2" })), null);
    const [h, , s] = signToken(VALID).split(".");
    assert.equal(
      await userIdFromToken(`${h}.${Buffer.from(JSON.stringify({ ...VALID, sub: "mallory" })).toString("base64url")}.${s}`),
      null,
    );
    assert.equal(await userIdFromToken("not-a-jwt"), null);
  });

  it("returns null for an expired token, or one that isn't a signed-in user's", async () => {
    assert.equal(await userIdFromToken(signToken({ ...VALID, exp: NOW / 1000 - 1 })), null);
    assert.equal(await userIdFromToken(signToken({ ...VALID, role: "anon" })), null);
  });

  it("accepts a token issued a moment ahead of our clock", async () => {
    assert.equal(await userIdFromToken(signToken({ ...VALID, iat: Math.floor(NOW / 1000) + 5 })), "alice");
  });
});

const limited = new Hono<ApiEnv>();
limited.use("*", async (c, next) => {
  c.set("userId", c.req.header("x-test-user")!);
  await next();
});
limited.post("/", rateLimit({ name: "upload", limit: 2, windowMs: 500 }), (c) => c.json({ ok: true }));

function post(user: string) {
  return limited.request("/", { method: "POST", headers: { "x-test-user": user } });
}

describe("rateLimit", () => {
  it("limits each user separately, and lets them in again once the window passes", async () => {
    assert.equal((await post("alice")).status, 200);
    assert.equal((await post("alice")).status, 200);
    const third = await post("alice");
    assert.equal(third.status, 429);
    assert.equal(third.headers.get("retry-after"), "1");
    assert.match(((await third.json()) as { error: string }).error, /Too many upload requests/);

    assert.equal((await post("bob")).status, 200);

    await sleep(510); // alice's requests have left the window
    assert.equal((await post("alice")).status, 200);
    assert.equal((await post("alice")).status, 200);
    assert.equal((await post("alice")).status, 429);
  });
});

async function seenAddress(hops: number, forwarded: string) {
  process.env.TRUSTED_PROXY_HOPS = String(hops);
  const api = new Hono<ApiEnv>().get("/", (c) => c.text(clientAddress(c)));
  const connection = { incoming: { socket: { remoteAddress: "9.9.9.9" } } };
  return (await api.request("/", { headers: { "x-forwarded-for": forwarded } }, connection)).text();
}

describe("clientAddress", () => {
  it("ignores X-Forwarded-For with no trusted proxy, so a client can't pick its own address", async () => {
    assert.equal(await seenAddress(0, "6.6.6.6"), "9.9.9.9");
  });

  it("takes the address the outermost trusted proxy saw, not one the client added in front", async () => {
    assert.equal(await seenAddress(1, "6.6.6.6, 1.2.3.4"), "1.2.3.4");
    assert.equal(await seenAddress(2, "6.6.6.6, 1.2.3.4, 10.0.0.1"), "1.2.3.4");
  });

  it("answers unknown when the header is shorter than the proxy chain", async () => {
    assert.equal(await seenAddress(2, "1.2.3.4"), "unknown");
  });
});
