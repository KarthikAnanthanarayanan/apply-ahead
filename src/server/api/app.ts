import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import type { PgBoss } from "pg-boss";
import { FILE_TOO_LARGE, MAX_FILE_BYTES } from "../matching/profile/parsing/uploadResume.js";
import { getApplied } from "./jobs/functions/applied.js";
import { saveApplied } from "./jobs/functions/apply.js";
import { getLoading } from "./jobs/functions/loading.js";
import { getMore } from "./jobs/functions/more.js";
import { postSeen } from "./jobs/functions/seen.js";
import { getYours } from "./jobs/functions/yours.js";
import { clientAddress, jsonSizeLimit, rateLimit, requireSignIn, type ApiEnv } from "./middleware.js";
import { postConfirm } from "./profile/functions/confirm.js";
import { getProfile } from "./profile/functions/profile.js";
import { getResumeStatus } from "./resume/functions/status.js";
import { postResume } from "./resume/functions/upload.js";
import { getStats } from "./stats/functions/stats.js";
import { postOpened } from "./tailor/functions/opened.js";
import { getPrompt } from "./tailor/functions/prompt.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// The site (applyahead.com.au) and the API (api.applyahead.com.au) are different origins, so the browser blocks
// the site from reading API responses unless the API lists it here. CORS_ORIGINS is that allowlist (comma-separated).
// API tells the browser which websites may read its response
export function readCorsOrigins(corsOriginsSetting: string | undefined): string[] {
  const origins = (corsOriginsSetting ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  // for local, we pass an empty list and pass out an empty one because its a same-origin request which doesn't need CORs permissions
  // since its same origin (http://localhost:5173), not cross origin

  for (const origin of origins) {
    // CORS_ORIGINS=https://applyahead.com.au gives ["https://applyahead.com.au"]
    if (URL.parse(origin)?.origin !== origin) {
      throw new Error(`CORS_ORIGINS must list origins such as https://example.com, got "${origin}"`);
    }
  }
  return origins;
}

export function createApp(boss: PgBoss, corsOrigins: string[]): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();

  app.use("/api/*", compress()); // zips the data for lower CPU usage
  app.use(
    "*",
    secureHeaders({
      // defaultSrc 'none': if an API response is ever opened as a page, it may load nothing (no scripts, styles, images); the API only serves JSON FOR MALICIOUS DATA THAT WE INGESTED
      // frameAncestors prevents putting images/ads for clicking on and sending to other malcisious websites
      contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      // older version of frameAncestors
      xFrameOptions: "DENY",
    }),
  );

  if (corsOrigins.length > 0) {
    app.use(
      "/api/*",
      cors({
        origin: corsOrigins,
        allowMethods: ["GET", "POST", "DELETE", "OPTIONS"], // options request is automatically sent by the browser to trigger middleware code
        allowHeaders: ["Authorization", "Content-Type"],
        exposeHeaders: ["Retry-After"], // tells client to retry after x sec (something rate-limiter sends automatically)
      }),
    );
  }

  // 1. PUBLIC ROUTES: anyone, signed in or not. They come before section 2, so the sign-in check doesn't run for them.
  const feedRate = rateLimit({ name: "job list", limit: 120, windowMs: MINUTE, key: clientAddress });
  const statsRate = rateLimit({ name: "stats", limit: 60, windowMs: MINUTE, key: clientAddress });

  app.get("/api/jobs/more", feedRate, getMore);
  app.get("/api/stats", statsRate, getStats);

  // 2. SIGN-IN CHECK: runs for every route below. The limit per address comes first, so bad tokens are limited too.
  app.use("/api/*", rateLimit({ name: "API", limit: 600, windowMs: MINUTE, key: clientAddress }));
  app.use("/api/*", requireSignIn);

  // 3. SIGNED-IN ROUTES: each limit is per user, and routes given the same one share it.
  // Resume
  const statusRate = rateLimit({ name: "resume status", limit: 120, windowMs: MINUTE });
  const uploadRate = rateLimit({ name: "upload", limit: 10, windowMs: HOUR }); // each upload is parsed by Gemini
  const uploadSizeLimit = bodyLimit({
    maxSize: MAX_FILE_BYTES + 64 * 1024, // the form's own bytes around the file
    onError: (c) => c.json({ error: FILE_TOO_LARGE }, 400),
  });
  app.get("/api/resume", statusRate, getResumeStatus);
  app.post("/api/resume", uploadRate, uploadSizeLimit, postResume(boss));

  // Profile
  const profileRate = rateLimit({ name: "profile", limit: 120, windowMs: MINUTE });
  // Each confirmation can embed new role summaries and the profile, and scores every open job.
  const confirmRate = rateLimit({ name: "confirm", limit: 20, windowMs: HOUR });
  app.get("/api/profile", profileRate, getProfile);
  app.post("/api/profile/confirm", confirmRate, jsonSizeLimit(64 * 1024), postConfirm(boss));

  // Jobs
  const listRate = rateLimit({ name: "match list", limit: 120, windowMs: MINUTE });
  const loadingRate = rateLimit({ name: "loading", limit: 120, windowMs: MINUTE });
  const appliedRate = rateLimit({ name: "applied", limit: 120, windowMs: MINUTE });
  const seenRate = rateLimit({ name: "seen", limit: 30, windowMs: MINUTE });
  app.get("/api/jobs/yours", listRate, getYours);
  app.get("/api/jobs/applied", listRate, getApplied);
  app.get("/api/jobs/loading", loadingRate, getLoading(boss));
  app.post("/api/jobs/:jobId/applied", appliedRate, saveApplied(true));
  app.delete("/api/jobs/:jobId/applied", appliedRate, saveApplied(false));
  app.post("/api/jobs/seen", seenRate, jsonSizeLimit(8 * 1024), postSeen);

  // Tailor
  const tailorRate = rateLimit({ name: "tailor", limit: 120, windowMs: MINUTE });
  app.get("/api/tailor/:jobId", tailorRate, getPrompt);
  app.post("/api/tailor/:jobId/:ai", tailorRate, postOpened);

  app.notFound((c) => c.json({ error: "Not found." }, 404)); // route not found, has a callback functions for each request to handle errors appropriately
  app.onError((_err, c) => c.json({ error: "Something went wrong. Please try again." }, 500)); // catch all for db, gemini issues etc.

  return app;
}
