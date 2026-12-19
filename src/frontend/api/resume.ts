import { ApiError, request } from "./client";
import type { Contact, Education, Level, ProfileProject, ProfileRole } from "./profile";

export interface ResumeProfile {
  level: Level;
  suggested_roles: string[]; // 3-5 distinct titles; a student's intern titles first
  years_experience: number | null;
  skills: string[];
  experience: ProfileRole[];
  education: Education[];
  projects: ProfileProject[];
  contact?: Contact; // missing on a resume read before contact details were
  achievements?: string[];
  certifications?: string[]; // missing on a resume read before certifications were
}

export interface ResumeStatus {
  status: "parsing" | "ready" | "failed";
  profile: ResumeProfile | null; // null until it's ready
}

export async function fetchLatestResume(token: string): Promise<ResumeStatus | null> {
  try {
    return await request<ResumeStatus>("/resume", { token });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}
