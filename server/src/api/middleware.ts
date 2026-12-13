import { createPublicKey, verify, type KeyObject } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { requireEnv } from "../../../database/env.js";
import type { ApiEnv } from "./app.js";

// Supabase signs its access tokens with an ES256 key whose public half is SUPABASE_JWT_KEYS (the project's
// /auth/v1/.well-known/jwks.json), so a token is checked here without a request to Supabase Auth. A public key can
// only verify, never sign. A signed-out session's token stays valid until it expires (an hour at most).
type Jwks = Map<string, KeyObject>;

export function readJwks(raw = requireEnv("SUPABASE_JWT_KEYS")[0]): Jwks {
  const parsed = JSON.parse(raw) as { keys?: (JsonWebKey & { kid?: string })[] };
  const keys = new Map((parsed.keys ?? []).filter((jwk) => jwk.kid).map((jwk) => [jwk.kid!, createPublicKey({ key: jwk, format: "jwk" })]));
  if (keys.size === 0) throw new Error("SUPABASE_JWT_KEYS has no keys: set it to the JSON at <SUPABASE_URL>/auth/v1/.well-known/jwks.json");
  return keys;
}

const decode = (part: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

// The user a signed-in Supabase access token is for; null when it isn't one, isn't signed by a key of ours or has expired.
export async function userIdFromToken(token: string, keys: Jwks): Promise<string | null> {
  const [header, payload, signature] = token.split(".");
  if (!header || !payload || !signature) return null;
  const head = decode(header);
  const claims = decode(payload);
  const key = typeof head?.kid === "string" ? keys.get(head.kid) : undefined;
  if (!key || head?.alg !== "ES256" || !claims) return null;
  const signed = verify(
    "sha256",
    Buffer.from(`${header}.${payload}`),
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  if (!signed) return null;
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) return null;
  if (claims.role !== "authenticated" || typeof claims.sub !== "string" || !claims.sub) return null;
  return claims.sub;
}

// Rate limit every user who runs on 1 API process
export function rateLimit({
  name,
  limit,
  windowMs,
  key = (c) => c.get("userId"),
}: {
  key?: (c: Context<ApiEnv>) => string;
  name: string;
  limit: number;
  windowMs: number;
}): MiddlewareHandler<ApiEnv> {
  const requests = new Map<string, number[]>(); // userId -> request times in a window, oldest to newest reqs
  return async (c, next) => {
    const userId = key(c);
    const time = Date.now();
    // Users whose requests have all left the window are forgotten once 10,000 are remembered.
    if (requests.size >= 10_000 && !requests.has(userId)) {
      for (const [user, times] of requests) if (times.at(-1)! <= time - windowMs) requests.delete(user);
    }
    const recent = (requests.get(userId) ?? []).filter((at) => at > time - windowMs);
    requests.set(userId, recent);
    if (recent.length >= limit) {
      const retryAfterSeconds = Math.ceil((recent[0]! + windowMs - time) / 1000);
      c.header("Retry-After", String(retryAfterSeconds));
      return c.json({ error: `Too many ${name} requests. Try again in ${retryAfterSeconds} seconds.` }, 429);
    }
    recent.push(time);
    await next();
  };
}

// The address a request came from, for rate limits. With no proxy in front (hops 0), that's the connection's own
// address, since a client can put anything in X-Forwarded-For. Behind proxies, each one appends the address it was
// reached from, so the entry `hops` places from the end is the one the outermost trusted proxy saw.
export function addressReader(hops: number): (c: Context<ApiEnv>) => string {
  return (c) => {
    if (hops > 0) {
      const chain = (c.req.header("x-forwarded-for") ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      const address = chain[chain.length - hops];
      if (address) return address;
    }
    try {
      return getConnInfo(c).remote.address ?? "unknown";
    } catch {
      return "unknown";
    }
  };
}
