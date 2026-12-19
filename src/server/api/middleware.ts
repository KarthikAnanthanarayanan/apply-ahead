import { createPublicKey, verify, type KeyObject } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getConnInfo } from "@hono/node-server/conninfo";
import { requireEnv } from "../../env/server.js";
import type { ApiEnv, Services } from "./services.js";

// Supabase's public signing keys by id, so tokens are checked here without a request to Supabase Auth. The catch: a
// signed-out session's token stays valid until it expires (an hour at most).
export function readPublicKeys(keysJson = requireEnv("SUPABASE_JWT_KEYS")[0]): Map<string, KeyObject> {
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

export async function userIdFromToken(token: string, keys: Map<string, KeyObject>): Promise<string | null> {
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

// Only for a token requireSignIn has already verified: this checks nothing itself.
export const tokenClaims = (c: Context<ApiEnv>) => decodeTokenPart(c.req.header("authorization")!.split(" ")[1]!.split(".")[1]!)!;

export async function tokenUserId(c: Context<ApiEnv>, services: Services): Promise<string | null> {
  const [scheme, token] = (c.req.header("authorization") ?? "").split(" ");
  return scheme.toLowerCase() === "bearer" && token ? await services.userIdFromToken(token) : null;
}

export function requireSignIn(services: Services): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const userId = await tokenUserId(c, services);
    if (!userId) return c.json({ error: "Sign in to continue." }, 401);
    c.set("userId", userId);
    await next();
  };
}

export const jsonSizeLimit = (maxSize: number): MiddlewareHandler =>
  bodyLimit({ maxSize, onError: (c) => c.json({ error: "The request body is too large." }, 400) });

// Counts in memory, so each API process has its own limits.
export function rateLimit({
  name,
  limit,
  windowMs,
  key = (c) => c.get("userId"),
}: {
  name: string;
  limit: number;
  windowMs: number;
  key?: (c: Context<ApiEnv>) => string;
}): MiddlewareHandler<ApiEnv> {
  const requestTimes = new Map<string, number[]>(); // oldest first
  return async (c, next) => {
    const requester = key(c);
    const time = Date.now();
    // Keeps the map from growing forever.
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

// A client can put anything in X-Forwarded-For, so only the entries our own proxies appended count: the one `proxyHops`
// from the end is the address the outermost of them saw.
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
