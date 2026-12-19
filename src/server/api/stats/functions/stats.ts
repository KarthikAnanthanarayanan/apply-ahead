import type { Context } from "hono";
import { loadStats } from "../../../../database/queries/jobBoards/feed/feed.js";
import type { ApiEnv } from "../../middleware.js";

// GET /stats
// How many jobs and employers there are.
export const getStats = async (c: Context<ApiEnv>) => c.json(await loadStats());
