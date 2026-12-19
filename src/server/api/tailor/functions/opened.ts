import type { Context } from "hono";
import { z } from "zod";
import { recordTailored } from "../../../../database/queries/tailor/tailor.js";
import type { ApiEnv } from "../../middleware.js";

// POST /tailor/:jobId/:ai
// Records the AI the user opened the prompt in, so their lists show the job Tailored.
export async function postOpened(c: Context<ApiEnv>) {
  const parsed = z.object({ jobId: z.uuid(), ai: z.enum(["claude", "chatgpt"]) }).safeParse(c.req.param());
  if (!parsed.success) return c.json({ error: z.prettifyError(parsed.error) }, 400);
  await recordTailored(c.get("userId"), parsed.data.jobId, parsed.data.ai);
  return c.body(null, 204);
}
