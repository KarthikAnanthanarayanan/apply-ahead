import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { FILE_TOO_LARGE, MAX_FILE_BYTES } from "../../matching/profile/parsing/uploadResume.js";
import { rateLimit } from "../middleware.js";
import type { ApiEnv, Services } from "../services.js";
import { getResumeStatus } from "./status.js";
import { postResume } from "./upload.js";

// Signed in only.
export function resumeRoutes(services: Services): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();
  const statusRate = rateLimit({ name: "resume status", limit: 120, windowMs: 60_000 });
  // Each upload is stored and parsed by Gemini.
  const uploadRate = rateLimit({ name: "upload", limit: 10, windowMs: 60 * 60_000 });
  // Stops reading a body far past the size limit; uploadResume checks the file's own size and type.
  const uploadSizeLimit = bodyLimit({
    maxSize: MAX_FILE_BYTES + 64 * 1024, // and the form's boundaries and headers around the file
    onError: (c) => c.json({ error: FILE_TOO_LARGE }, 400),
  });

  routes.get("/resume", statusRate, getResumeStatus(services));
  routes.post("/resume", uploadRate, uploadSizeLimit, postResume(services));

  return routes;
}
