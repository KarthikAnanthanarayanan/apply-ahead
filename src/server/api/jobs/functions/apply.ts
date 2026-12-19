import type { Context } from "hono";
import { z } from "zod";
import { clearApplied, jobNotFound, setApplied } from "../../../../database/queries/jobBoards/feed/apply.js";
import { countMatches } from "../../../../database/queries/jobBoards/feed/matches.js";
import { MIN_YOURS } from "../../../matching/matching/matchingSql.js";
import { scoreMatches } from "../../../matching/matching/scoreMatches.js";
import type { ApiEnv } from "../../middleware.js";

// POST /jobs/:jobId/applied marks a job applied; DELETE moves it back.
export const saveApplied = (applied: boolean) => async (c: Context<ApiEnv>) => {
  const parsedJobId = z.uuid().safeParse(c.req.param("jobId"));
  if (!parsedJobId.success) return c.json({ error: z.prettifyError(parsedJobId.error) }, 400);
  const userId = c.get("userId");
  try {
    if (applied) await setApplied(userId, parsedJobId.data);
    else await clearApplied(userId, parsedJobId.data);
  } catch (err) {
    if (err === jobNotFound) return c.json({ error: jobNotFound.message }, 404);
    throw err; // for db errors
  }
  // Not awaited: the move is saved. A job moved back waits for the next scoring run.
  if (applied) void topUpIfShort(userId);
  return c.body(null, 204);
};

// Scores the user again only when applying has left Yours under its minimum.
async function topUpIfShort(userId: string): Promise<void> {
  try {
    if ((await countMatches(userId)) < MIN_YOURS) await scoreMatches(userId);
  } catch (err) {
    console.error(`Topping up Yours failed for user ${userId}:`, err);
  }
}
