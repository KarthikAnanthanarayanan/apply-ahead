import type { Context } from "hono";
import { z } from "zod";
import { jobNotFound } from "../../../database/queries/jobBoards/feed/apply.js";
import type { ApiEnv, Services } from "../services.js";

// POST /jobs/:jobId/applied marks a job applied; DELETE moves it back.
export const saveApplied = (services: Services, applied: boolean) => async (c: Context<ApiEnv>) => {
  const parsedJobId = z.uuid().safeParse(c.req.param("jobId"));
  if (!parsedJobId.success) return c.json({ error: z.prettifyError(parsedJobId.error) }, 400);
  const userId = c.get("userId");
  try {
    await services.setApplied(userId, parsedJobId.data, applied);
  } catch (err) {
    if (err === jobNotFound) return c.json({ error: jobNotFound.message }, 404);
    throw err;
  }
  // The move is saved by now, so a failure below doesn't fail the request.
  await services.topUpYours(userId).catch(() => {});
  // Scoring again can move a job between Yours and More roles (null), so the client is told where it went.
  const matchScore = applied ? undefined : await services.yoursScore(userId, parsedJobId.data).catch(() => undefined);
  return c.json({ jobId: parsedJobId.data, matchScore });
};
