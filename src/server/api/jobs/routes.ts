import { Hono } from "hono";
import { jsonSizeLimit, rateLimit } from "../middleware.js";
import type { ApiEnv, Services } from "../services.js";
import { getApplied } from "./functions/applied.js";
import { saveApplied } from "./functions/apply.js";
import { getMore } from "./functions/more.js";
import { getPreparation } from "./functions/preparation.js";
import { postSeen } from "./functions/seen.js";
import { getYours } from "./functions/yours.js";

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
  const preparationRate = rateLimit({ name: "preparation", limit: 120, windowMs: 60_000 });
  const appliedRate = rateLimit({ name: "applied", limit: 120, windowMs: 60_000 });
  const seenRate = rateLimit({ name: "seen", limit: 30, windowMs: 60_000 });

  routes.get("/jobs/yours", listRate, getYours(services));
  routes.get("/jobs/applied", listRate, getApplied(services));
  routes.get("/jobs/preparation", preparationRate, getPreparation(services));
  routes.post("/jobs/:jobId/applied", appliedRate, saveApplied(services, true));
  routes.delete("/jobs/:jobId/applied", appliedRate, saveApplied(services, false));
  routes.post("/jobs/seen", seenRate, jsonSizeLimit(8 * 1024), postSeen(services));

  return routes;
}
