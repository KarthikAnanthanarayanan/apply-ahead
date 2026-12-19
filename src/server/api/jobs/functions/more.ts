import type { Context } from "hono";
import { tokenUserId } from "../../middleware.js";
import type { ApiEnv, Services } from "../../services.js";

// GET /jobs/more
// Newest first: every job for a visitor, the jobs not matched to them for a signed-in user.
export const getMore = (services: Services) => async (c: Context<ApiEnv>) => {
  const userId = await tokenUserId(c, services);

  // Token did not produce a user but a token was sent (e.g. expired tokens etc.)
  if (!userId && c.req.header("authorization") !== undefined) return c.json({ error: "Sign in to continue." }, 401);
  const page = await services.listFeed(userId, c.req.queries());
  if (!page.ok) return c.json({ error: page.reason }, 400);
  const counted = "total" in page ? { total: page.total } : { counts: page.counts }; // listFeed returns 2 different shapes (visitor = total, one num | sign-in = all 3 nums)
  return c.json({ jobs: page.jobs, nextCursor: page.nextCursor, ...counted });
};
