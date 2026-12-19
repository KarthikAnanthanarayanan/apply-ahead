import type { Context } from "hono";
import { z } from "zod";
import { jobNotFound } from "../../../../database/queries/jobBoards/feed/apply.js";
import { MIN_YOURS } from "../../../matching/matching/matchingSql.js";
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
  // Not awaited: the move is saved. A job moved back waits for the next scoring run.
  if (applied) void topUpIfShort(services, userId);
  return c.body(null, 204);
};

// Scores the user again only when applying has left Yours under its minimum.
async function topUpIfShort(services: Services, userId: string): Promise<void> {
  try {
    if ((await services.countYours(userId)) < MIN_YOURS) await services.topUpYours(userId);
  } catch (err) {
    console.error(`Topping up Yours failed for user ${userId}:`, err);
  }
}
