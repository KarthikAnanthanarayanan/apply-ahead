import { request } from "./client";
import type { Contact, Education, Level, ProfileProject, ProfileRole } from "./profile";

// PROFILE THAT GEMINI PARSES FROM RESUME 
export interface ResumeProfile {
  level: Level;
  suggested_roles: string[];
  years_experience: number | null;
  skills: string[];
  experience: ProfileRole[];
  education: Education[];
  projects: ProfileProject[];
  contact?: Contact;
  achievements?: string[];
  certifications?: string[];
}

export interface ResumeStatus {
  status: "parsing" | "ready" | "failed";
  profile: ResumeProfile | null; // null until it's ready
}

export async function fetchLatestResume(token: string): Promise<ResumeStatus | null> {
  try {
    return await request<ResumeStatus>("/resume", token);
  } catch (err) {
    if (err instanceof Error && err.cause === 404) return null;
    throw err;
  }
}
