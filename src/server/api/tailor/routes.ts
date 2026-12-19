import { Hono } from "hono";
import { rateLimit } from "../middleware.js";
import type { ApiEnv, Services } from "../services.js";
import { postOpened } from "./functions/opened.js";
import { getPrompt } from "./functions/prompt.js";

// Signed in only.
export function tailorRoutes(services: Services): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  const tailorRate = rateLimit({ name: "tailor", limit: 120, windowMs: 60_000 });

  routes.get("/tailor/:jobId", tailorRate, getPrompt(services));
  routes.post("/tailor/:jobId/:ai", tailorRate, postOpened(services));

  return routes;
}
