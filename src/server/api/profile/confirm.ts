import type { Context } from "hono";
import type { ApiEnv, Services } from "../services.js";

// POST /profile/confirm
// confirmProfile checks the body against ConfirmedProfileSchema.
export const postConfirm = (services: Services) => async (c: Context<ApiEnv>) => {
  const result = await services.confirmProfile(c.get("userId"), await c.req.json().catch(() => null));
  if (!result.ok) return c.json({ error: result.reason }, 400);
  return c.json({
    ok: true,
    unmappedRoles: [], // always empty
  });
};
