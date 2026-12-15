import { loadLatestParsedProfile, loadLatestResume, loadParsedProfile, type ParseStatus } from "../../../../database/queries/resumes.js";
import { ResumeProfileSchema, type ResumeProfile } from "./profile.js";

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

export interface ParseResumeData {
  userId: string;
  resumeId: string;
  reparse?: boolean; // a file read before and failed, uploaded again: its Gemini request waits behind first uploads
}

export interface ResumeStatus {
  resumeId: string;
  status: ParseStatus;
  profile: ResumeProfile | null;
  fileName: string | null;
}

// What the frontend polls after an upload: the newest upload's status, with the profile once it's ready.
export async function loadResumeStatus(userId: string): Promise<ResumeStatus | null> {
  const latest = await loadLatestResume(userId);
  if (!latest) return null;
  // Every attempt at a parse is over well within this. One still parsing after it lost its queued parse (the worker
  // stopped during its last attempt), and would otherwise be polled forever; uploading the file again queues it again.
  const stale = latest.parse_status === "parsing" && Date.now() - Date.parse(latest.uploaded_at) > STALE_PARSE_MS;
  return {
    resumeId: latest.id,
    status: stale ? "failed" : latest.parse_status,
    profile: latest.parse_status === "ready" ? asProfile(await loadParsedProfile(latest.id)) : null,
    fileName: fileNameOf(latest.file_path),
  };
}

// The name a resume was uploaded under, from its file's path; null when it had none.
export function fileNameOf(filePath: string): string | null {
  const name = filePath.slice(filePath.indexOf("/") + 1);
  if (!name) return null;
  return name.replace(/(?:=[0-9A-F]{2})+/g, (run) => Buffer.from(run.replaceAll("=", ""), "hex").toString("utf8"));
}

const STALE_PARSE_MS = 60 * 60_000;

// The newest parsed resume. While a newer upload is still parsing, or failed, this is the one before it.
export async function loadLatestResumeProfile(userId: string): Promise<ResumeProfile | null> {
  return asProfile(await loadLatestParsedProfile(userId));
}

const asProfile = (raw: unknown): ResumeProfile | null => {
  const parsed = ResumeProfileSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
};
