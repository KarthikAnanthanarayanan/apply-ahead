import type { Context } from "hono";
import { z } from "zod";
import type { ApiEnv, Services } from "../services.js";

const SeenSchema = z.object({ jobIds: z.array(z.uuid()).transform((ids) => ids.slice(0, 50)) });

// POST /jobs/seen
// The jobs of Yours the user has just looked at, for retraining the match model.
export const postSeen = (services: Services) => async (c: Context<ApiEnv>) => {
  const parsedBody = SeenSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsedBody.success) return c.json({ error: z.prettifyError(parsedBody.error) }, 400);
  await services.recordJobsSeen(c.get("userId"), [...new Set(parsedBody.data.jobIds)]);
  return c.json({ ok: true });
};
