import type { Context } from "hono";
import type { ApiEnv, Services } from "../../services.js";

// GET /jobs/preparation
// This is for the loading banner shown
export const getPreparation = (services: Services) => async (c: Context<ApiEnv>) =>
  c.json({ loading: await services.areMatchesLoading(c.get("userId")) });
