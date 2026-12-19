import type { Context } from "hono";
import type { ApiEnv, Services } from "../../services.js";

// GET /jobs/applied
// Applied: the matches the user has applied to, most recently applied first.
export const getApplied = (services: Services) => async (c: Context<ApiEnv>) => {
  const userId = c.get("userId");
  const [page, preparation] = await Promise.all([services.listApplied(userId, c.req.queries()), services.matchesPreparation(userId)]);
  if (!page.ok) return c.json({ error: page.reason }, 400);
  return c.json({ matches: page.matches, nextCursor: page.nextCursor, counts: page.counts, ...preparation });
};
