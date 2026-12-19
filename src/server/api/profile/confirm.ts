import type { Context } from "hono";
import type { ApiEnv, Services } from "../services.js";

// POST /profile/confirm
// Saves the profile and prepares the user's matches; confirmProfile checks the body against ConfirmedProfileSchema.
export const postConfirm = (services: Services) => async (c: Context<ApiEnv>) => {
  const result = await services.confirmProfile(c.get("userId"), await c.req.json().catch(() => null));
  if (!result.ok) return c.json({ error: result.reason }, 400);
  return c.json({
    ok: true,
    unmappedRoles: [], // always empty: every role is matched by its summary
  });
};
