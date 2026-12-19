import type { Context } from "hono";
import type { ApiEnv, Services } from "../../services.js";

// GET /stats
// How many jobs and employers there are.
export const getStats = (services: Services) => async (c: Context<ApiEnv>) => c.json(await services.loadStats());
