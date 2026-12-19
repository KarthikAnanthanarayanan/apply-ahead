import type { Context } from "hono";
import { loadStats } from "../../../../database/queries/jobBoards/feed/feed.js";

// GET /stats
// How many jobs and employers there are.
export const getStats = async (c: Context) => c.json(await loadStats());
