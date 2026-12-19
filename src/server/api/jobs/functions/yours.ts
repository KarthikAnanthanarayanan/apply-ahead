import type { Context } from "hono";
import { listYours } from "../../../jobBoards/feed/matchFeed.js";
import type { ApiEnv } from "../../middleware.js";

// GET /jobs/yours
// Yours: every match not applied to, best score first.
export async function getYours(c: Context<ApiEnv>) {
  const page = await listYours(c.get("userId"), c.req.queries());
  if (!page.ok) return c.json({ error: page.reason }, 400);
  return c.json({ matches: page.matches, nextCursor: page.nextCursor, counts: page.counts });
}
