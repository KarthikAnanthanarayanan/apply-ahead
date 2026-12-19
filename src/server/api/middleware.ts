import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { decode, verifyWithJwks } from "hono/jwt";
import type { HonoJsonWebKey } from "hono/utils/jwt/jws";
import { requireEnv } from "../../env/server.js";
import type { ApiEnv, Services } from "./services.js";

// 1. SIGN-IN
// Supabase signs each token with its private key. We check that with its public keys, without calling Supabase.
export function readPublicKeys(keysJson = requireEnv("SUPABASE_JWT_KEYS")[0]): HonoJsonWebKey[] {
  return JSON.parse(keysJson).keys;
}

// The user a token belongs to, or null if it's forged, expired or not a signed-in user's.
export async function userIdFromToken(token: string, keys: HonoJsonWebKey[]): Promise<string | null> {
  try {
    // iat (issued at) isn't checked: if our clock is a second behind Supabase's, a brand new token would be refused.
    const claims = await verifyWithJwks(token, { keys, allowedAlgorithms: ["ES256"], verification: { iat: false } });
    return claims.role === "authenticated" ? (claims.sub as string) : null;
  } catch {
    return null;
  }
}

// The header is "Authorization: Bearer <token>".
const readToken = (c: Context<ApiEnv>) => c.req.header("authorization")?.split(" ")[1];

export async function tokenUserId(c: Context<ApiEnv>, services: Services): Promise<string | null> {
  const token = readToken(c);
  return token ? services.userIdFromToken(token) : null;
}

// What the token says about the user. Only use it after requireSignIn: this doesn't check the token.
export const tokenClaims = (c: Context<ApiEnv>) => decode(readToken(c)!).payload;

export function requireSignIn(services: Services): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const userId = await tokenUserId(c, services);
    if (!userId) return c.json({ error: "Sign in to continue." }, 401);
    c.set("userId", userId);
    await next();
  };
}

// 2. LIMITS
export const jsonSizeLimit = (maxSize: number): MiddlewareHandler =>
  bodyLimit({ maxSize, onError: (c) => c.json({ error: "The request body is too large." }, 400) });

type RateLimit = {
  name: string;
  limit: number;
  windowMs: number;
  key?: (c: Context<ApiEnv>) => string; // who to count by: the signed-in user unless given
};

// Allows `limit` requests per window, which starts at the first request. Counted in memory, so each API process counts separately.
export function rateLimit({ name, limit, windowMs, key = (c) => c.get("userId") }: RateLimit): MiddlewareHandler<ApiEnv> {
  const windows = new Map<string, { count: number; endsAt: number }>();
  return async (c, next) => {
    const requester = key(c);
    let window = windows.get(requester);
    if (!window) {
      window = { count: 0, endsAt: Date.now() + windowMs };
      windows.set(requester, window);
      setTimeout(() => windows.delete(requester), windowMs).unref(); // unref: doesn't hold up a shutdown
    }
    window.count++;
    if (window.count > limit) {
      const seconds = Math.max(1, Math.ceil((window.endsAt - Date.now()) / 1000));
      c.header("Retry-After", String(seconds));
      return c.json({ error: `Too many ${name} requests. Try again in ${seconds} seconds.` }, 429);
    }
    await next();
  };
}

// The visitor's address. Each proxy adds the address it saw to the end of X-Forwarded-For, and visitors can fake the
// start of it, so we count back from the end.
export function clientAddressReader(proxyHops: number): (c: Context<ApiEnv>) => string {
  return (c) => {
    if (proxyHops === 0) return getConnInfo(c).remote.address ?? "unknown";
    return c.req.header("x-forwarded-for")?.split(",").at(-proxyHops)?.trim() ?? "unknown";
  };
}
