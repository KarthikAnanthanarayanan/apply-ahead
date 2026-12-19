import type { Context } from "hono";
import { listApplied } from "../../../jobBoards/feed/appliedFeed.js";
import type { ApiEnv } from "../../middleware.js";

// GET /jobs/applied
// Applied: the matches the user has applied to, most recently applied first.
export async function getApplied(c: Context<ApiEnv>) {
  const page = await listApplied(c.get("userId"), c.req.queries());
  if (!page.ok) return c.json({ error: page.reason }, 400);
  return c.json({ matches: page.matches, nextCursor: page.nextCursor, counts: page.counts });
}
