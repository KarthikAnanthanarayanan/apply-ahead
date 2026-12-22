import { request } from "./client";

export type Level = "entry" | "mid" | "senior";

// EDUCATION
export interface Education {
  qualification: string;
  institution: string | null;
  graduation_year: number | null;
  graduation_month?: number | null; // 1-12; missing on a profile saved before months
  completed: boolean;
  grade?: string | null; // "WAM 95.40"; missing on a profile saved before grades
}

// CONTACT
export const CONTACT_FIELDS = ["name", "phone", "email", "location", "linkedin", "github", "website"] as const;
export type Contact = Partial<Record<(typeof CONTACT_FIELDS)[number], string | null>>;

// EXPERIENCE
export interface ProfileRole {
  title: string;
  company: string | null;
  start: string | null;
  end: string | null;
  highlights: string[];
}

// PROJECT
export interface ProfileProject {
  name: string;
  description: string;
  tools: string[];
}

// FINAL PROFILE (GEMINI RESUME + USER EDITS)
export interface ConfirmedProfile {
  wanted_roles: string[]; // 1-5
  level: Level;
  years_experience: number | null;
  skills: string[];
  education: Education[];
  experience: ProfileRole[];
  projects: ProfileProject[];
  contact: Contact;
  achievements: string[];
  certifications: string[];
}

// AFTER SAVED & MATCHES ARE GOTTON
export interface SavedProfile {
  profile: ConfirmedProfile | null;
  matches: number;
}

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

export async function uploadResume(file: File, token: string): Promise<void> {
  const form = new FormData();
  form.append("file", file);
  await request("/resume", token, "POST", form);
}

export async function fetchLatestResume(token: string): Promise<ResumeStatus | null> {
  try {
    return await request<ResumeStatus>("/resume", token);
  } catch (err) {
    if (err instanceof Error && err.cause === 404) return null;
    throw err;
  }
}
