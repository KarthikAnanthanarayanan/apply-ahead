import { createHash } from "node:crypto";
import { createProfileIfMissing } from "../../../../../database/queries/profiles.js";
import { loadResume, markResumeFailed, replaceResume, uploadResumeFile } from "../../../../../database/queries/resumes.js";
import { detectFormat } from "./readResumeText.js";
import type { ParseResumeData } from "./parseResume.js";
import { statusOf } from "./loadParsedResume.js";

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // the bucket's file_size_limit for each resume

// Sentinel errors
export const UNSUPPORTED_FILE = "Please upload a PDF or Word (.docx) file.";
export const FILE_TOO_LARGE = "The file is larger than 10 MB.";
export const DAILY_LIMIT = "You've uploaded 5 resumes in the last 24 hours. Upload this one again tomorrow.";

export const DAILY_PARSES = process.env.APP_ENV === "local" ? 1_000_000 : 5; // local testing vs prod

export type UploadResult = { ok: true; resumeId: string; status: "parsing" | "ready" } | { ok: false; reason: string }; // parsing | ready | error

export async function uploadResume(
  queueParse: (data: ParseResumeData) => Promise<void>,
  userId: string,
  bytes: Uint8Array,
): Promise<UploadResult> {
  if (bytes.byteLength === 0) return { ok: false, reason: "The file is empty." };
  if (bytes.byteLength > MAX_FILE_BYTES) return { ok: false, reason: FILE_TOO_LARGE };
  const format = detectFormat(bytes);
  if (!format) return { ok: false, reason: UNSUPPORTED_FILE };

  const fileHash = createHash("sha256").update(bytes).digest("hex");
  const current = await loadResume(userId);
  // The same file again, parsed or still parsing then use that as it will be inefficient to parse again
  if (current?.file_hash === fileHash) {
    const status = statusOf(current);
    if (status !== "failed") return { ok: true, resumeId: current.id, status };
  }

  await createProfileIfMissing(userId); // create profile before connecting resume to it
  const row = await replaceResume(userId, fileHash, DAILY_PARSES);

  if (!row) return { ok: false, reason: DAILY_LIMIT }; // only way row is null is if daily_limit (5) is hit as if its db error, error's thrown
  try {
    await uploadResumeFile(row.file_path, bytes, format.mime);
  } catch (err) {
    await markResumeFailed(userId, fileHash, "its file couldn't be stored").catch(() => {});
    throw err;
  }

  // Queue parsing for gemini by putting message in PARSE_RESUME
  await queueParse({ userId, ...(current?.file_hash === fileHash && { reparse: true }) });
  return { ok: true, resumeId: row.id, status: "parsing" };
}
