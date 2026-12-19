import type { Context } from "hono";
import { z } from "zod";
import { clearApplied, jobNotFound, setApplied } from "../../../../database/queries/jobBoards/feed/apply.js";
import { countMatches } from "../../../../database/queries/jobBoards/feed/matches.js";
import { MIN_YOURS } from "../../../matching/matching/matchingSql.js";
import { scoreMatches } from "../../../matching/matching/scoreMatches.js";

// POST /jobs/:jobId/applied marks a job applied; DELETE moves it back.
export const saveApplied = (applied: boolean) => {
  const toppingUp = new Map<string, boolean>(); // the users being topped up, and whether they've applied again since
  return async (c: Context) => {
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
    if (applied) void topUpIfShort(userId, toppingUp);
    return c.body(null, 204);
  };
};

// Scores the user again only when applying has left Yours under its minimum. One run at a time for a user, then one more
// for all the jobs they applied to meanwhile.
async function topUpIfShort(userId: string, toppingUp: Map<string, boolean>): Promise<void> {
  if (toppingUp.has(userId)) return void toppingUp.set(userId, true);
  try {
    do {
      toppingUp.set(userId, false);
      if ((await countMatches(userId)) < MIN_YOURS) await scoreMatches(userId);
    } while (toppingUp.get(userId));
  } catch (err) {
    console.error(`Topping up Yours failed for user ${userId}:`, err);
  } finally {
    toppingUp.delete(userId);
  }
}
