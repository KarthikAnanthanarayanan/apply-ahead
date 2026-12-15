import { loadResume, type ParseStatus, type ResumeRow } from "../../../../database/queries/resumes.js";
import { ResumeProfileSchema, type ResumeProfile } from "./profileSchemas.js";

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
  return { resumeId: resume.id, status: statusOf(resume), profile: profileOf(resume) };
}

// Checks whether status should be failed by seeing if its stale
export function statusOf(resume: ResumeRow): ParseStatus {
  const stale = resume.parse_status === "parsing" && Date.now() - Date.parse(resume.uploaded_at) > STALE_PARSE_MS;
  return stale ? "failed" : resume.parse_status;
}

// The user's parsed resume and is called everywhere
export async function loadResumeProfile(userId: string): Promise<ResumeProfile | null> {
  return profileOf(await loadResume(userId));
}

// Gemini's reading of the resume, once it's parsed.
function profileOf(resume: ResumeRow | null): ResumeProfile | null {
  if (resume?.parse_status !== "ready") return null;
  const parsed = ResumeProfileSchema.safeParse(resume.gemini_profile);
  return parsed.success ? parsed.data : null;
}
