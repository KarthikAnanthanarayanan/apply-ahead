import { createHash } from "node:crypto";
import { createProfileIfMissing } from "../../../../database/queries/profiles.js";
import {
  addResume,
  deleteOlderResumes,
  deleteResume,
  loadLatestResume,
  loadUploads,
  updateResume,
  uploadResumeFile,
} from "../../../../database/queries/resumes.js";
import { detectFormat } from "./readResumeText.js";
import type { ParseResumeData } from "./parseResume.js";

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // the bucket's file_size_limit

export const UNSUPPORTED_FILE = "Please upload a PDF or Word (.docx) file.";
export const FILE_TOO_LARGE = "The file is larger than 10 MB.";
// Gemini reads at most this many of a user's resumes a day; locally (npm run dev) there's no cap, to test many resumes.
export const DAILY_PARSES = process.env.APP_ENV === "local" && process.env.NO_RESUME_CAP === "1" ? 1_000_000 : 5;
export const DAILY_LIMIT = "You've uploaded 5 resumes in the last 24 hours. Upload this one again tomorrow.";

export type UploadResult = { ok: true; resumeId: string; status: "parsing" | "ready" } | { ok: false; reason: string };

// Stores a resume and queues it for parseResume. A file the user uploaded before (the same bytes) reuses its parse; a new
// one is a new row of theirs in resumes, and they may add DAILY_PARSES in 24 hours. Its file is stored under the name
// they uploaded it under (resumeFilePath), which stays the row's once the file is deleted.
export async function uploadResume(
  queueParse: (data: ParseResumeData) => Promise<void>,
  userId: string,
  bytes: Uint8Array,
  fileName: string | null,
): Promise<UploadResult> {
  if (bytes.byteLength === 0) return { ok: false, reason: "The file is empty." };
  if (bytes.byteLength > MAX_FILE_BYTES) return { ok: false, reason: FILE_TOO_LARGE };
  const format = detectFormat(bytes);
  if (!format) return { ok: false, reason: UNSUPPORTED_FILE };

  const fileHash = createHash("sha256").update(bytes).digest("hex");
  const uploads = await loadUploads(userId, fileHash);
  // A file the user uploaded before that didn't fail: parsed, or still parsing
  const existing = uploads.find((row) => row.parse_status !== "failed");
  if (existing) {
    const latest = await loadLatestResume(userId);
    if (existing.parse_status === "ready" && latest?.id === existing.id) return { ok: true, resumeId: existing.id, status: "ready" };

    // It's the newest upload now, and a parse queued again below is timed from now (loadResumeStatus reports one still
    // parsing an hour after upload as failed). One still parsing gets its file stored again, as deleting an older resume
    // of the same name may have removed it.
    if (existing.parse_status === "parsing") await uploadResumeFile(existing.file_path, bytes, format.mime);
    const uploadedAt = await updateResume(existing.id, { uploaded_at: new Date().toISOString() });
    if (uploadedAt === null) throw new Error("This resume was deleted while it was being uploaded");

    // this is when the resume was parsed but was uploaded a while back with many reuploads in the middle so cleanup older ones
    if (existing.parse_status === "ready") {
      await deleteOlderResumes({ ...existing, uploaded_at: uploadedAt });
      return { ok: true, resumeId: existing.id, status: "ready" };
    }

    // one still parsing is queued again (its parse may have been lost)
    await queueParse({ userId, resumeId: existing.id });
    return { ok: true, resumeId: existing.id, status: "parsing" };
  }
  const reparse = uploads.length > 0; // read before and failed: reading it again is a re-parse

  await createProfileIfMissing(userId);
  // The row first, so a file over the day's limit is never stored. Two uploads of the same file at once both reach
  // here and get one row: each stores the same bytes at its path.
  const saved = await addResume(userId, resumeFilePath(userId, fileName, format.extension), fileHash, DAILY_PARSES);
  if (!saved) return { ok: false, reason: DAILY_LIMIT };
  const { row, added } = saved;
  if (row.parse_status === "ready") return { ok: true, resumeId: row.id, status: "ready" };
  try {
    await uploadResumeFile(row.file_path, bytes, format.mime);
  } catch (err) {
    // Not stored, so not uploaded: its row goes, unless another upload of the file made it.
    if (added) await deleteResume(row.id).catch(() => {});
    throw err;
  }

  await queueParse({ userId, resumeId: row.id, ...(reparse && { reparse }) });
  return { ok: true, resumeId: row.id, status: "parsing" };
}

// A resume's file is stored as <user id>/<the name it was uploaded under>, so its path carries its name (resumes has no
// other column for it). Storage takes only some characters in a key: every other one is written as its UTF-8 bytes,
// each =XX, and "=" itself as =3D, so "Résumé.pdf" is stored as "R=C3=A9sum=C3=A9.pdf". Migration 0097 encodes the
// names stored before it the same way.

const KEPT = /^[A-Za-z0-9 ._()!'&@,;$-]$/;
const MAX_KEY_PART = 255; // a key's last part can be no longer

// Where an upload's file is stored: the name it was uploaded under, without a folder, on one line and at most 255
// characters, encoded; or resume.<extension> when it came without one (or with only dots).
export function resumeFilePath(userId: string, fileName: string | null, extension: string): string {
  const name = (fileName ?? "")
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 255);
  let encoded = "";
  for (const char of name) {
    const part = KEPT.test(char)
      ? char
      : [...Buffer.from(char, "utf8")].map((byte) => `=${byte.toString(16).toUpperCase().padStart(2, "0")}`).join("");
    if (encoded.length + part.length > MAX_KEY_PART) break;
    encoded += part;
  }
  return `${userId}/${/^\.*$/.test(encoded) ? `resume.${extension}` : encoded}`;
}
