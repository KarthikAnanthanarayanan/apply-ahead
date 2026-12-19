import type { Context } from "hono";
import { z } from "zod";
import { tailorResume } from "../../../tailor/tailor.js";
import { tokenClaims, type ApiEnv } from "../../middleware.js";

// GET /tailor/:jobId
// The prompt for tailoring the user's resume to the job, with links that open it in ChatGPT and Claude.
export async function getPrompt(c: Context<ApiEnv>) {
  const parsedJobId = z.uuid().safeParse(c.req.param("jobId"));
  if (!parsedJobId.success) return c.json({ error: z.prettifyError(parsedJobId.error) }, 400);
  const tailored = await tailorResume(c.get("userId"), parsedJobId.data, tokenClaims(c));
  if (!tailored.ok && tailored.missing === "job") return c.json({ error: "That job is no longer open." }, 404);
  if (!tailored.ok) return c.json({ error: "Add your profile to tailor your resume." }, 409);
  return c.json({ prompt: tailored.prompt, links: tailored.links });
}
