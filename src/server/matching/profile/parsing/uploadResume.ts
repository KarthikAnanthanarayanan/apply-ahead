import { createHash } from "node:crypto";
import { createProfileIfMissing } from "../../../../database/queries/matching/profile/profiles.js";
import {
  dailyParsesUsedUp,
  loadResume,
  markResumeFailed,
  replaceResume,
  uploadResumeFile,
} from "../../../../database/queries/matching/profile/parsing/resumes.js";
import { detectFormat } from "./readResumeText.js";
import { statusOf } from "./loadParsedResume.js";

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // the bucket's file_size_limit for each resume

// Sentinel errors
const UNSUPPORTED_FILE = "Please upload a PDF or Word (.docx) file.";
export const FILE_TOO_LARGE = "The file is larger than 10 MB.";
export const DAILY_LIMIT = "You've uploaded 5 resumes in the last 24 hours. Upload this one again tomorrow.";

export const DAILY_PARSES = process.env.APP_ENV === "local" ? 1_000_000 : 5; // local testing vs prod

export type UploadResult = { ok: true; status: "parsing" | "ready" } | { ok: false; reason: string }; // parsing | ready | error

export async function uploadResume(
  queueParse: (userId: string) => Promise<void>,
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
    if (status !== "failed") return { ok: true, status };
  }

  await createProfileIfMissing(userId); // create profile before connecting resume to it
  try {
    await replaceResume(userId, fileHash, DAILY_PARSES);
  } catch (err) {
    if (err === dailyParsesUsedUp) return { ok: false, reason: DAILY_LIMIT };
    throw err;
  }
  try {
    await uploadResumeFile(userId, bytes, format.mime);
  } catch (err) {
    await markResumeFailed(userId, fileHash).catch(() => {});
    throw err;
  }

  // Queue parsing for gemini by putting message in PARSE_RESUME
  await queueParse(userId);
  return { ok: true, status: "parsing" };
}
