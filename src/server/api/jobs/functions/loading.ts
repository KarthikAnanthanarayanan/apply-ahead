import type { Context } from "hono";
import type { PgBoss } from "pg-boss";
import { PREPARE_MATCHES } from "../../../worker/queues.js";

// GET /jobs/loading
// This is for the loading banner shown: true until the worker finishes the user's prepare-matches job
export const getLoading = (boss: PgBoss) => async (c: Context) => {
  const jobs = await boss.findJobs(PREPARE_MATCHES, { key: `user:${c.get("userId")}` });
  return c.json({ loading: jobs.some((job) => ["created", "retry", "active"].includes(job.state)) });
};
