import type { Context } from "hono";
import { z } from "zod";
import { jobNotFound } from "../../../../database/queries/jobBoards/feed/apply.js";
import type { ApiEnv, Services } from "../../services.js";

// POST /jobs/:jobId/applied marks a job applied; DELETE moves it back.
export const saveApplied = (services: Services, applied: boolean) => async (c: Context<ApiEnv>) => {
  const parsedJobId = z.uuid().safeParse(c.req.param("jobId"));
  if (!parsedJobId.success) return c.json({ error: z.prettifyError(parsedJobId.error) }, 400);
  const userId = c.get("userId");
  try {
    await services.setApplied(userId, parsedJobId.data, applied);
  } catch (err) {
    if (err === jobNotFound) return c.json({ error: jobNotFound.message }, 404);
    throw err; // for db errors
  }
  // The move is saved by now, so failing to score again doesn't fail the request.
  await services.topUpYours(userId).catch(() => {}); // very shit logic and performance
  return c.body(null, 204);
};
