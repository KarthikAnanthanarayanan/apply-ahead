import type { Context } from "hono";
import { z } from "zod";
import { TAILOR_AIS, clearTailored, recordTailored } from "../../../../database/queries/tailor/tailor.js";

// POST /tailor/:jobId/:ai
// Records the AI the user opened the prompt in, so their lists show the job Tailored.
export async function postTailored(c: Context) {
  const parsed = z.object({ jobId: z.uuid(), ai: z.enum(TAILOR_AIS) }).safeParse(c.req.param());
  if (!parsed.success) return c.json({ error: z.prettifyError(parsed.error) }, 400);
  await recordTailored(c.get("userId"), parsed.data.jobId, parsed.data.ai);
  return c.body(null, 204);
}

export async function deleteTailored(c: Context) {
  const parsedJobId = z.uuid().safeParse(c.req.param("jobId"));
  if (!parsedJobId.success) return c.json({ error: z.prettifyError(parsedJobId.error) }, 400);
  await clearTailored(c.get("userId"), parsedJobId.data);
  return c.body(null, 204);
}
