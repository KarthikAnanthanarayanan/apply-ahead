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
export const jsonSizeLimit = (maxSize: number) => sizeLimit(maxSize, "The request body is too large.");

export function sizeLimit(maxSize: number, error: string): MiddlewareHandler {
  const refuse = (c: Context) => c.json({ error }, 400);
  const limit = bodyLimit({ maxSize, onError: refuse });
  // A body that says it's too big is refused unopened: bodyLimit leaves it half read, and the server then closes its
  // connection, failing whichever request a proxy has sent on it since.
  return async (c, next) => (Number(c.req.header("content-length")) > maxSize ? refuse(c) : limit(c, next));
}

// Enforces ratelimits
export function rateLimit(name: string, limit: number, windowMs: number): MiddlewareHandler {
  const counts = new Map<string, number>(); // requests so far, per user or IP address

  return async (c, next) => {
    const requester = c.get("userId") ?? clientAddress(c); // the signed-in user, or the IP address before sign-in (IP used as a fallback for non-signed in users)
    const count = (counts.get(requester) ?? 0) + 1;
    counts.set(requester, count);

    if (count === 1) setTimeout(() => counts.delete(requester), windowMs).unref(); // first request is what starts the window
    if (count > limit) return c.json({ error: `Too many ${name} requests. Try again later.` }, 429);

    await next();
  };
}

// Get the client address based on the number of proxies and redirects
export function clientAddress(c: Context): string {
  const proxyHops = Number(process.env.TRUSTED_PROXY_HOPS || 0); // how many proxies sit in front of the API
  if (proxyHops === 0) return getConnInfo(c).remote.address ?? "unknown"; // only proxies store request in header so we can get directly here without it
  return c.req.header("x-forwarded-for")?.split(",").at(-proxyHops)?.trim() ?? "unknown";
}
