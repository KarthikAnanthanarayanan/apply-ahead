import type { Context } from "hono";
import type { ApiEnv, Services } from "../../services.js";

// GET /jobs/yours
// Yours: every match not applied to, best score first.
export const getYours = (services: Services) => async (c: Context<ApiEnv>) => {
  const page = await services.listYours(c.get("userId"), c.req.queries());
  if (!page.ok) return c.json({ error: page.reason }, 400);
  return c.json({ matches: page.matches, nextCursor: page.nextCursor, counts: page.counts });
};
