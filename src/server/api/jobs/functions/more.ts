import type { Context } from "hono";
import { tokenUserId } from "../../middleware.js";
import type { ApiEnv, Services } from "../../services.js";

// GET /jobs/more
// Newest first: every job for a visitor, the jobs not matched to them for a signed-in user.
export const getMore = (services: Services) => async (c: Context<ApiEnv>) => {
  const userId = await tokenUserId(c, services);
  // A bad token is refused, not treated as a visitor.
  if (!userId && c.req.header("authorization") !== undefined) return c.json({ error: "Sign in to continue." }, 401);
  const [page, preparation] = await Promise.all([
    services.listFeed(userId, c.req.queries()),
    userId ? services.matchesPreparation(userId) : {},
  ]);
  if (!page.ok) return c.json({ error: page.reason }, 400);
  const counted = "total" in page ? { total: page.total } : { counts: page.counts };
  return c.json({ jobs: page.jobs, nextCursor: page.nextCursor, ...counted, ...preparation });
};
