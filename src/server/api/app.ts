import { Hono } from "hono";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { jobsRoutes, publicJobsRoutes } from "./jobs/routes.js";
import { rateLimit, requireSignIn } from "./middleware.js";
import { profileRoutes } from "./profile/routes.js";
import { resumeRoutes } from "./resume/routes.js";
import type { ApiEnv, Services } from "./services.js";
import { publicStatsRoutes } from "./stats/routes.js";
import { tailorRoutes } from "./tailor/routes.js";

export const API_PREFIX = "/api";

// The browser origins allowed to call the API from another origin, from CORS_ORIGINS: a comma-separated list such as
// "https://applyahead.com.au,https://www.applyahead.com.au". None when unset, so only same-origin pages can call it.
export function readCorsOrigins(corsOriginsSetting: string | undefined): string[] {
  const origins = (corsOriginsSetting ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  for (const origin of origins) {
    if (URL.parse(origin)?.origin !== origin) {
      throw new Error(`CORS_ORIGINS must list origins such as https://example.com, got "${origin}"`);
    }
  }
  return origins;
}

export function createApp(services: Services, { corsOrigins = [] }: { corsOrigins?: string[] } = {}): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();

  // JSON shrinks about five times gzipped: the feed's first page is 14 KB, 3 KB sent.
  app.use(`${API_PREFIX}/*`, compress());
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      xFrameOptions: "DENY",
    }),
  );
  if (corsOrigins.length > 0) {
    app.use(
      `${API_PREFIX}/*`,
      cors({
        origin: corsOrigins,
        allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
        allowHeaders: ["Authorization", "Content-Type"],
        exposeHeaders: ["Retry-After"],
        maxAge: 600,
      }),
    );
  }

  // Routes a visitor can call, registered before the signed-in ones so the token check doesn't run for them.
  for (const routes of [publicJobsRoutes, publicStatsRoutes]) app.route(API_PREFIX, routes(services));

  // Every signed-in route checks its token, so cap requests per address before that, valid token or not.
  const signedInRoutes = new Hono<ApiEnv>();
  signedInRoutes.use("*", rateLimit({ name: "API", limit: 600, windowMs: 60_000, key: services.clientAddress }));
  signedInRoutes.use("*", requireSignIn(services.userIdFromToken));
  for (const routes of [resumeRoutes, profileRoutes, jobsRoutes, tailorRoutes]) signedInRoutes.route("/", routes(services));
  app.route(API_PREFIX, signedInRoutes);

  app.notFound((c) => c.json({ error: "Not found." }, 404));
  app.onError((_err, c) => {
    return c.json({ error: "Something went wrong. Please try again." }, 500);
  });

  return app;
}
