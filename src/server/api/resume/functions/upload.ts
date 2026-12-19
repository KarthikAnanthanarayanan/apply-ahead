import type { Context } from "hono";
import type { PgBoss } from "pg-boss";
import { z } from "zod";
import { uploadResume } from "../../../matching/profile/parsing/uploadResume.js";
import { PARSE_RESUME } from "../../../worker/queues.js";
import { queueForUser } from "../../../worker/userJobs.js";
import type { ApiEnv } from "../../middleware.js";

const UploadSchema = z.object({ file: z.instanceof(File) });

// POST /resume
// uploadResume checks the file's type, size and the day's parses, then queues the parsing for the worker.
export const postResume = (boss: PgBoss) => async (c: Context<ApiEnv>) => {
  const upload = UploadSchema.safeParse(await c.req.parseBody().catch(() => ({})));
  if (!upload.success) return c.json({ error: z.prettifyError(upload.error) }, 400);
  const bytes = new Uint8Array(await upload.data.file.arrayBuffer());
  const queueParsing = (userId: string) => queueForUser(boss, PARSE_RESUME, userId);
  const result = await uploadResume(queueParsing, c.get("userId"), bytes);
  if (!result.ok) return c.json({ error: result.reason }, 400);
  return c.body(null, 202); // GET /resume has the parsed resume once it's ready
};
