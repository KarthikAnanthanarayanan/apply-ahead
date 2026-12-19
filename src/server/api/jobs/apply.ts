import type { Context } from "hono";
import { z } from "zod";
import { jobNotFound } from "../../../database/queries/jobBoards/feed/apply.js";
import type { ApiEnv, Services } from "../services.js";

// POST /jobs/:jobId/applied and DELETE /jobs/:jobId/applied
// Marks the user's own match applied (POST) or moves it back to their open matches (DELETE).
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
  // None of these failures fails the move.
  await services.topUpYours(userId).catch(() => {});
  // Moved back: its score in Yours once scored again, or null in More roles. Scoring again while it was in Applied can
  // give it a place in Yours or take it away, so the client can't tell where it went.
  const matchScore = applied ? undefined : await services.yoursScore(userId, parsedJobId.data).catch(() => undefined);
  return c.json({ jobId: parsedJobId.data, matchScore });
};
