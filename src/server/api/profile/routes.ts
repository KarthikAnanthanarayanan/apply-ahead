import { Hono } from "hono";
import { jsonSizeLimit, rateLimit } from "../middleware.js";
import type { ApiEnv, Services } from "../services.js";
import { postConfirm } from "./functions/confirm.js";
import { getProfile } from "./functions/profile.js";

// Signed in only.
export function profileRoutes(services: Services): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  const readRate = rateLimit({ name: "profile", limit: 120, windowMs: 60_000 });
  // Each confirmation can embed new role summaries and the profile, and scores every open job.
  const confirmRate = rateLimit({ name: "confirm", limit: 20, windowMs: 60 * 60_000 });

  routes.get("/profile", readRate, getProfile(services));
  routes.post("/profile/confirm", confirmRate, jsonSizeLimit(64 * 1024), postConfirm(services));

  return routes;
}
