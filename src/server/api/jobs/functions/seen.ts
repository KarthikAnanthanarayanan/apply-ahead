import type { Context } from "hono";
import { z } from "zod";
import { recordJobsSeen } from "../../../../database/queries/matching/training/feedback.js";
import type { ApiEnv } from "../../middleware.js";

const SeenSchema = z.object({ jobIds: z.array(z.uuid()).transform((ids) => ids.slice(0, 50)) });

// POST /jobs/seen
// The jobs of Yours the user has just looked at, for retraining the match model.
export async function postSeen(c: Context<ApiEnv>) {
  const parsedBody = SeenSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsedBody.success) return c.json({ error: z.prettifyError(parsedBody.error) }, 400);
  await recordJobsSeen(c.get("userId"), [...new Set(parsedBody.data.jobIds)]);
  return c.body(null, 204);
}
