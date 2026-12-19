import type { Context } from "hono";
import { z } from "zod";
import type { ApiEnv, Services } from "../../services.js";

const UploadSchema = z.object({ file: z.instanceof(File) });

// POST /resume
// uploadResume checks the file's type, size and the day's parses.
export const postResume = (services: Services) => async (c: Context<ApiEnv>) => {
  const upload = UploadSchema.safeParse(await c.req.parseBody().catch(() => ({})));
  if (!upload.success) return c.json({ error: z.prettifyError(upload.error) }, 400);
  const bytes = new Uint8Array(await upload.data.file.arrayBuffer());
  const result = await services.uploadResume(c.get("userId"), bytes);
  if (!result.ok) return c.json({ error: result.reason }, 400);
  return c.body(null, 202); // GET /resume has the parsed resume once it's ready
};
