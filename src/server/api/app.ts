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

// CORS_ORIGINS is comma-separated; unset, only same-origin pages can call the API.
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

  app.use("/api/*", compress());
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      xFrameOptions: "DENY",
    }),
  );
  if (corsOrigins.length > 0) {
    app.use(
      "/api/*",
      cors({
        origin: corsOrigins,
        allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
        allowHeaders: ["Authorization", "Content-Type"],
        exposeHeaders: ["Retry-After"],
        maxAge: 600,
      }),
    );
  }

  // Public routes, registered before the signed-in ones so the token check doesn't run for them.
  app.route("/api", publicJobsRoutes(services));
  app.route("/api", publicStatsRoutes(services));

  // Per address, before the token check, so bad tokens are limited too.
  const signedInRoutes = new Hono<ApiEnv>();
  signedInRoutes.use("*", rateLimit({ name: "API", limit: 600, windowMs: 60_000, key: services.clientAddress }));
  signedInRoutes.use("*", requireSignIn(services.userIdFromToken));
  for (const routes of [resumeRoutes, profileRoutes, jobsRoutes, tailorRoutes]) signedInRoutes.route("/", routes(services));
  app.route("/api", signedInRoutes);

  app.notFound((c) => c.json({ error: "Not found." }, 404));
  app.onError((_err, c) => c.json({ error: "Something went wrong. Please try again." }, 500));

  return app;
}
