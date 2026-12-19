import { Hono } from "hono";
import { jsonSizeLimit, rateLimit } from "../middleware.js";
import type { ApiEnv, Services } from "../services.js";
import { getApplied } from "./applied.js";
import { saveApplied } from "./apply.js";
import { getMore } from "./more.js";
import { postSeen } from "./seen.js";
import { getYours } from "./yours.js";

// Anyone, signed in or not.
export function publicJobsRoutes(services: Services): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  const feedRate = rateLimit({ name: "job list", limit: 120, windowMs: 60_000, key: services.clientAddress });

  routes.get("/jobs/more", feedRate, getMore(services));

  return routes;
}

// Signed in only.
export function jobsRoutes(services: Services): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  const listRate = rateLimit({ name: "match list", limit: 120, windowMs: 60_000 });
  const appliedRate = rateLimit({ name: "applied", limit: 120, windowMs: 60_000 });
  const seenRate = rateLimit({ name: "seen", limit: 30, windowMs: 60_000 });

  routes.get("/jobs/yours", listRate, getYours(services));
  routes.get("/jobs/applied", listRate, getApplied(services));
  routes.post("/jobs/:jobId/applied", appliedRate, saveApplied(services, true));
  routes.delete("/jobs/:jobId/applied", appliedRate, saveApplied(services, false));
  routes.post("/jobs/seen", seenRate, jsonSizeLimit(8 * 1024), postSeen(services));

  return routes;
}
