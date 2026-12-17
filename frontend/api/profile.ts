export type Level = "entry" | "mid" | "senior";

export interface Education {
  qualification: string;
  institution: string | null;
  graduation_year: number | null;
  graduation_month?: number | null; // 1-12; missing on a profile saved before months
  completed: boolean;
  grade?: string | null; // "WAM 95.40"; missing on a profile saved before grades
}

export const CONTACT_FIELDS = ["name", "phone", "email", "location", "linkedin", "github", "website"] as const;
export type Contact = Partial<Record<(typeof CONTACT_FIELDS)[number], string | null>>; // a field the resume didn't give is null or missing

// start and end are "YYYY-MM" or "YYYY"; a null end is the current role.
export interface ProfileRole {
  title: string;
  company: string | null;
  start: string | null;
  end: string | null;
  highlights: string[];
}

export interface ProfileProject {
  name: string;
  description: string;
  tools: string[];
}

export interface ConfirmedProfile {
  wanted_roles: string[]; // 1-5
  level: Level;
  years_experience: number | null; // from the resume, not shown: what matching reads
  skills: string[];
  education: Education[];
  experience: ProfileRole[];
  projects: ProfileProject[];
  contact: Contact;
  achievements: string[];
  certifications: string[];
}

export interface SavedProfile {
  profile: ConfirmedProfile | null;
  matches: number; // jobs scored so far
}
