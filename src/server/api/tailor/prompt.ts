import type { Context } from "hono";
import { z } from "zod";
import { tokenClaims } from "../middleware.js";
import type { ApiEnv, Services } from "../services.js";

// GET /tailor/:jobId
// The prompt for the user's resume tailored to the job, ready to open in ChatGPT or Claude.
export const getPrompt = (services: Services) => async (c: Context<ApiEnv>) => {
  const parsedJobId = z.uuid().safeParse(c.req.param("jobId"));
  if (!parsedJobId.success) return c.json({ error: z.prettifyError(parsedJobId.error) }, 400);
  // The signed-in middleware has verified this token.
  const claims = tokenClaims((c.req.header("authorization") ?? "").split(" ")[1] ?? "");
  const tailored = await services.tailor(c.get("userId"), parsedJobId.data, claims);
  if (!tailored.ok && tailored.missing === "job") return c.json({ error: "That job is no longer open." }, 404);
  if (!tailored.ok) return c.json({ error: "Add your profile to tailor your resume." }, 409);
  return c.json({ prompt: tailored.prompt, links: tailored.links });
};
