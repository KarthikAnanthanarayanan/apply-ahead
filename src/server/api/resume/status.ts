import type { Context } from "hono";
import type { ApiEnv, Services } from "../services.js";

// GET /resume
// The user's latest resume and how far its parsing has got; the frontend polls it while parsing. A failed parse carries
// no reason: the page asks for the resume again, whatever went wrong.
export const getResumeStatus = (services: Services) => async (c: Context<ApiEnv>) => {
  const resume = await services.loadResumeStatus(c.get("userId"));
  if (!resume) return c.json({ error: "No resume uploaded yet." }, 404);
  return c.json({
    resumeId: resume.resumeId,
    status: resume.status,
    ...(resume.status === "ready" ? { profile: resume.profile } : {}),
  });
};
