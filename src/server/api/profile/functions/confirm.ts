import type { Context } from "hono";
import type { ApiEnv, Services } from "../../services.js";

// POST /profile/confirm
// confirmProfile checks the body against ConfirmedProfileSchema.
export const postConfirm = (services: Services) => async (c: Context<ApiEnv>) => {
  const result = await services.confirmProfile(c.get("userId"), await c.req.json().catch(() => null));
  if (!result.ok) return c.json({ error: result.reason }, 400);
  return c.body(null, 202); // GET /jobs/preparation says while the matches are being prepared
};
