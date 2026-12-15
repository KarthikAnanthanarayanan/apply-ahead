import { loadParsedProfile, loadResume, type ParseStatus, type ResumeRow } from "../../../../database/queries/resumes.js";
import { ResumeProfileSchema, type ResumeProfile } from "./profileSchemas.js";

export interface ResumeStatus {
  resumeId: string;
  status: ParseStatus;
  profile: ResumeProfile | null;
}

// What the frontend polls after an upload: the upload's status, with the profile once it's ready.
export async function loadResumeStatus(userId: string): Promise<ResumeStatus | null> {
  const resume = await loadResume(userId);
  if (!resume) return null;
  const status = statusOf(resume);
  return { resumeId: resume.id, status, profile: status === "ready" ? asProfile(await loadParsedProfile(userId)) : null };
}

// Every attempt at a parse is over well within STALE_PARSE_MS. One still parsing after it lost its queued parse (the
// worker stopped during its last attempt) counts as failed, so it isn't polled forever and uploading it again parses it.
export function statusOf(resume: ResumeRow): ParseStatus {
  const stale = resume.parse_status === "parsing" && Date.now() - Date.parse(resume.uploaded_at) > STALE_PARSE_MS;
  return stale ? "failed" : resume.parse_status;
}

const STALE_PARSE_MS = 60 * 60_000;

// The user's parsed resume; null while their upload is parsing, or when it failed.
export async function loadLatestResumeProfile(userId: string): Promise<ResumeProfile | null> {
  return asProfile(await loadParsedProfile(userId));
}

const asProfile = (raw: unknown): ResumeProfile | null => {
  const parsed = ResumeProfileSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
};
