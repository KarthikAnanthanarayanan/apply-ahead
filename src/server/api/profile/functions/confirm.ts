import type { Context } from "hono";
import type { PgBoss } from "pg-boss";
import { confirmProfile } from "../../../matching/profile/confirming/confirmProfile.js";
import { PREPARE_MATCHES } from "../../../worker/queues.js";
import { queueForUser } from "../../../worker/userJobs.js";
import type { ApiEnv } from "../../middleware.js";

// POST /profile/confirm
// confirmProfile checks the body against ConfirmedProfileSchema, then queues the matching for the worker.
export const postConfirm = (boss: PgBoss) => async (c: Context<ApiEnv>) => {
  const queueMatching = (userId: string) => queueForUser(boss, PREPARE_MATCHES, userId);
  const result = await confirmProfile(queueMatching, c.get("userId"), await c.req.json().catch(() => null));
  if (!result.ok) return c.json({ error: result.reason }, 400);
  return c.body(null, 202);
};
