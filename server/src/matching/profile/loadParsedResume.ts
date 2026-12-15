import { loadLatestParsedProfile, loadLatestResume, loadParsedProfile, type ParseStatus } from "../../../../database/queries/resumes.js";
import { ResumeProfileSchema, type ResumeProfile } from "./profileSchemas.js";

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

// The name a resume was uploaded under, from its file's path as resumeFilePath (uploadResume.ts) encodes it; null when it
// had none.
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
