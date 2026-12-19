import type { Context } from "hono";
import { z } from "zod";
import type { ApiEnv, Services } from "../services.js";

const MAX_SEEN_JOB_IDS = 50; // job ids in one POST /jobs/seen

const SeenSchema = z.object({ jobIds: z.array(z.uuid()).transform((ids) => ids.slice(0, MAX_SEEN_JOB_IDS)) });

// POST /jobs/seen
// The jobs of Yours the user has just seen (in its top 20, at least half on screen for 800ms, each once a session),
// sent in batches by the page.
export const postSeen = (services: Services) => async (c: Context<ApiEnv>) => {
  const parsedBody = SeenSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsedBody.success) return c.json({ error: z.prettifyError(parsedBody.error) }, 400);
  await services.recordJobsSeen(c.get("userId"), [...new Set(parsedBody.data.jobIds)]);
  return c.json({ ok: true });
};
