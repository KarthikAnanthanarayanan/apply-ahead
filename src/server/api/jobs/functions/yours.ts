import type { Context } from "hono";
import type { ApiEnv, Services } from "../../services.js";

// GET /jobs/yours
// Yours: every match not applied to, best score first.
export const getYours = (services: Services) => async (c: Context<ApiEnv>) => {
  const userId = c.get("userId");
  const [page, preparation] = await Promise.all([services.listYours(userId, c.req.queries()), services.matchesPreparation(userId)]);
  if (!page.ok) return c.json({ error: page.reason }, 400);
  return c.json({ matches: page.matches, nextCursor: page.nextCursor, counts: page.counts, ...preparation });
};
