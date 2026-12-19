import type { Context } from "hono";
import { loadResumeStatus } from "../../../matching/profile/parsing/loadParsedResume.js";
import type { ApiEnv } from "../../middleware.js";

// GET /resume
// Polled by the page while the resume is parsed. A failed parse carries no reason: the page asks for the file again.
export async function getResumeStatus(c: Context<ApiEnv>) {
  const resume = await loadResumeStatus(c.get("userId"));
  if (!resume) return c.json({ error: "No resume uploaded yet." }, 404);
  return c.json({
    resumeId: resume.resumeId,
    status: resume.status,
    profile: resume.profile, // null until it's ready
  });
}
