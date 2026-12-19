import type { Context } from "hono";
import type { PgBoss } from "pg-boss";
import { PREPARE_MATCHES } from "../../../worker/queues.js";
import type { ApiEnv } from "../../middleware.js";

// GET /jobs/loading
// This is for the loading banner shown: true until the worker finishes the user's prepare-matches job
export const getLoading = (boss: PgBoss) => async (c: Context<ApiEnv>) => {
  const jobs = await boss.findJobs(PREPARE_MATCHES, { key: `user:${c.get("userId")}` });
  return c.json({ loading: ["created", "retry", "active"].includes(jobs.at(-1)?.state ?? "") });
};
