import type { Context } from "hono";
import { listFeed } from "../../../jobBoards/feed/listFeed.js";
import { tokenUserId, type ApiEnv } from "../../middleware.js";

// GET /jobs/more
// Newest first: every job for a visitor, the jobs not matched to them for a signed-in user.
export async function getMore(c: Context<ApiEnv>) {
  const userId = await tokenUserId(c);

  // Token did not produce a user but a token was sent (e.g. expired tokens etc.)
  if (!userId && c.req.header("authorization") !== undefined) return c.json({ error: "Sign in to continue." }, 401);
  const page = await listFeed(userId, c.req.queries());
  if (!page.ok) return c.json({ error: page.reason }, 400);
  const counted = "total" in page ? { total: page.total } : { counts: page.counts }; // listFeed returns 2 different shapes (visitor = total, one num | sign-in = all 3 nums)
  return c.json({ jobs: page.jobs, nextCursor: page.nextCursor, ...counted });
}
