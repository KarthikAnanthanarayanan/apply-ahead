import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { decode, verify } from "hono/jwt";
import { requireEnv } from "../../env/server.js";

// 1. SIGN-IN
const publicKey = JSON.parse(requireEnv("SUPABASE_JWT_KEYS")[0]).keys[0];

export async function userIdFromToken(token: string): Promise<string | null> {
  try {
    // iat (issued at) isn't checked: if our clock is a second behind Supabase's, a brand new token would be refused.
    const claims = await verify(token, publicKey, { alg: "ES256", iat: false });
    return claims.role === "authenticated" ? (claims.sub as string) : null; // if JWT is authenticated by the public key, then return userId (claims.sub)
  } catch {
    return null;
  }
}

// The header is "Authorization: Bearer <token>".
const readToken = (c: Context) => c.req.header("authorization")?.split(" ")[1];

// get token id from above
export async function tokenUserId(c: Context): Promise<string | null> {
  const token = readToken(c); // get bearer token to verify + extract userId
  return token ? userIdFromToken(token) : null;
}
// eyJhbGci… . eyJzdWIiOiIzZjJh…  . sig
//            ↓ decode (base64 → JSON)
// { sub: "3f2a…", email: "alice@example.com", user_metadata: { full_name: "Alice …" }, … }
export const tokenClaims = (c: Context) => decode(readToken(c)!).payload; // for resume extracting user details from token

// Saves the checked token's userId, which routes read with c.get("userId"): the only user id a route may use.
export const requireSignIn: MiddlewareHandler = async (c, next) => {
  // Hono passes in ctx and next based on order it is defined in app
  const userId = await tokenUserId(c);
  if (!userId) return c.json({ error: "Sign in to continue." }, 401);

  c.set("userId", userId);
  await next();
};

// 2. LIMITS
// just for size limit for data in requests
export const jsonSizeLimit = (maxSize: number): MiddlewareHandler =>
  bodyLimit({ maxSize, onError: (c) => c.json({ error: "The request body is too large." }, 400) });

// Allows `limit` requests per window, which starts at the first request. Counted in memory, so each API process counts separately.
// `key` says who to count by: the signed-in user unless given.
export function rateLimit(name: string, limit: number, windowMs: number, key = (c: Context): string => c.get("userId")): MiddlewareHandler {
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
export function clientAddress(c: Context): string {
  // just becuasre the platform i host prod on uses that unified proxy, i need to enforce per user rate limits by backtracking using proxy hops
  const proxyHops = Number(process.env.TRUSTED_PROXY_HOPS || 0); // how many proxies sit in front of the API
  if (proxyHops === 0) return getConnInfo(c).remote.address ?? "unknown";
  return c.req.header("x-forwarded-for")?.split(",").at(-proxyHops)?.trim() ?? "unknown";
}
