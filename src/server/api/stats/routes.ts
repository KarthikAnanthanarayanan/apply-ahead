import { Hono } from "hono";
import { rateLimit } from "../middleware.js";
import type { ApiEnv, Services } from "../services.js";
import { getStats } from "./functions/stats.js";

// Anyone, signed in or not.
export function publicStatsRoutes(services: Services): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  const statsRate = rateLimit({ name: "stats", limit: 60, windowMs: 60_000, key: services.clientAddress });

  routes.get("/stats", statsRate, getStats(services));

  return routes;
}
