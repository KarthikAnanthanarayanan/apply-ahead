import type { Context } from "hono";
import type { ApiEnv, Services } from "../../services.js";

// GET /resume
// Polled by the page while the resume is parsed. A failed parse carries no reason: the page asks for the file again.
export const getResumeStatus = (services: Services) => async (c: Context<ApiEnv>) => {
  const resume = await services.loadResumeStatus(c.get("userId"));
  if (!resume) return c.json({ error: "No resume uploaded yet." }, 404);
  return c.json({
    resumeId: resume.resumeId,
    status: resume.status,
    ...(resume.status === "ready" ? { profile: resume.profile } : {}),
  });
};
