import { loadResume, type ParseStatus, type ResumeRow } from "../../../../database/queries/matching/profile/parsing/resumes.js";
import type { ResumeProfile } from "../helpers/profileSchemas.js";

const STALE_PARSE_MS = 60 * 60_000;

export interface ResumeStatus {
  resumeId: string;
  status: ParseStatus;
  profile: ResumeProfile | null;
}

// Constantly polls for resume status and we read off db
export async function loadResumeStatus(userId: string): Promise<ResumeStatus | null> {
  const resume = await loadResume(userId);
  if (!resume) return null;
  // Gemini's reading of the resume, once it's parsed.
  const profile = resume.parse_status === "ready" ? (resume.gemini_profile as ResumeProfile) : null;
  return { resumeId: resume.id, status: statusOf(resume), profile };
}

// Checks whether status should be failed by seeing if its stale
export function statusOf(resume: ResumeRow): ParseStatus {
  const stale = resume.parse_status === "parsing" && Date.now() - Date.parse(resume.uploaded_at) > STALE_PARSE_MS;
  return stale ? "failed" : resume.parse_status;
}
