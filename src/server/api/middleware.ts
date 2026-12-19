import { createPublicKey, verify, type KeyObject } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getConnInfo } from "@hono/node-server/conninfo";
import { requireEnv } from "../../env/server.js";
import type { ApiEnv, SignedInServices } from "./services.js";

// Supabase signs its access tokens with an ES256 key whose public half is SUPABASE_JWT_KEYS (the project's
// /auth/v1/.well-known/jwks.json), so a token is checked here without a request to Supabase Auth. A public key can
// only verify, never sign. A signed-out session's token stays valid until it expires (an hour at most).
type PublicKeysById = Map<string, KeyObject>;

export function readPublicKeys(keysJson = requireEnv("SUPABASE_JWT_KEYS")[0]): PublicKeysById {
  const parsed = JSON.parse(keysJson) as { keys?: (JsonWebKey & { kid?: string })[] };
  const keys = new Map((parsed.keys ?? []).filter((jwk) => jwk.kid).map((jwk) => [jwk.kid!, createPublicKey({ key: jwk, format: "jwk" })]));
  if (keys.size === 0) throw new Error("SUPABASE_JWT_KEYS has no keys: set it to the JSON at <SUPABASE_URL>/auth/v1/.well-known/jwks.json");
  return keys;
}

const decodeTokenPart = (part: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

// The user a signed-in Supabase access token is for; null when it isn't one, isn't signed by a key of ours or has expired.
export async function userIdFromToken(token: string, keys: PublicKeysById): Promise<string | null> {
  const [header, payload, signature] = token.split(".");
  if (!header || !payload || !signature) return null;
  const headerFields = decodeTokenPart(header);
  const claims = decodeTokenPart(payload);
  const key = typeof headerFields?.kid === "string" ? keys.get(headerFields.kid) : undefined;
  if (!key || headerFields?.alg !== "ES256" || !claims) return null;
  const signatureValid = verify(
    "sha256",
    Buffer.from(`${header}.${payload}`),
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  if (!signatureValid) return null;
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) return null;
  if (claims.role !== "authenticated" || typeof claims.sub !== "string" || !claims.sub) return null;
  return claims.sub;
}

// The claims of a token userIdFromToken has already verified, such as email and user_metadata; empty when it can't be read.
export const tokenClaims = (token: string): Record<string, unknown> => decodeTokenPart(token.split(".")[1] ?? "") ?? {};

// The user id of the request's bearer token, or null without a valid one.
export async function tokenUserId(c: Context<ApiEnv>, userIdFromToken: SignedInServices["userIdFromToken"]): Promise<string | null> {
  const [scheme, token] = (c.req.header("authorization") ?? "").split(" ");
  return scheme.toLowerCase() === "bearer" && token ? await userIdFromToken(token) : null;
}

// Lets only a signed-in user through, setting userId from their verified token; anyone else gets 401.
export function requireSignIn(userIdFromToken: SignedInServices["userIdFromToken"]): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const userId = await tokenUserId(c, userIdFromToken);
    if (!userId) return c.json({ error: "Sign in to continue." }, 401);
    c.set("userId", userId);
    await next();
  };
}

// Stops reading a JSON body past maxSize bytes.
export const jsonSizeLimit = (maxSize: number): MiddlewareHandler =>
  bodyLimit({ maxSize, onError: (c) => c.json({ error: "The request body is too large." }, 400) });

// Rate limit every user who runs on 1 API process
export function rateLimit({
  name,
  limit,
  windowMs,
  key: requesterOf = (c) => c.get("userId"),
}: {
  key?: (c: Context<ApiEnv>) => string;
  name: string;
  limit: number;
  windowMs: number;
}): MiddlewareHandler<ApiEnv> {
  const requestTimes = new Map<string, number[]>(); // userId -> request times in a window, oldest to newest reqs
  return async (c, next) => {
    const requester = requesterOf(c);
    const time = Date.now();
    // Users whose requests have all left the window are forgotten once 10,000 are remembered.
    if (requestTimes.size >= 10_000 && !requestTimes.has(requester)) {
      for (const [user, times] of requestTimes) if (times.at(-1)! <= time - windowMs) requestTimes.delete(user);
    }
    const recent = (requestTimes.get(requester) ?? []).filter((at) => at > time - windowMs);
    requestTimes.set(requester, recent);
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
export function clientAddressReader(proxyHops: number): (c: Context<ApiEnv>) => string {
  return (c) => {
    if (proxyHops > 0) {
      const forwardedAddresses = (c.req.header("x-forwarded-for") ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      const address = forwardedAddresses[forwardedAddresses.length - proxyHops];
      if (address) return address;
    }
    try {
      return getConnInfo(c).remote.address ?? "unknown";
    } catch {
      return "unknown";
    }
  };
}
