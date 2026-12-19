import type { Context } from "hono";
import type { ApiEnv, Services } from "../../services.js";

// GET /profile
// The user's saved profile and how many jobs are in Yours.
export const getProfile = (services: Services) => async (c: Context<ApiEnv>) => c.json(await services.loadProfile(c.get("userId")));
