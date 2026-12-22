export type WorkMode = "on_site" | "hybrid" | "remote";
export type TailorAi = "claude" | "chatgpt";
export type EmploymentType = "internship" | "graduate" | "full_time" | "part_time" | "contract" | "casual";

// The job card: one shape for every list.
export interface Job {
  jobId: string;
  title: string;
  company: string | null;
  location: string | null; // "Sydney NSW", "Remote (Australia)"
  pay: string | null; // "$78k–$85k", "$40/hr"; null when the ad doesn't say
  applyUrl: string | null;
  workMode: WorkMode | null;
  employmentType: EmploymentType | null;
  postedAt: string;
  tailoredIn?: TailorAi | null; // the AI the user opened the job's Tailor prompt in
}

export interface Stats {
  jobs: number;
  employers: number;
}

export interface Match extends Job {
  matchScore: number | null; // 0-100; null for a More roles job applied to before it was scored
  appliedAt: string | null;
}

export interface MatchCounts {
  yours: number;
  more: number;
  applied: number;
}

export type Tab = keyof MatchCounts;

export function isMatch(job: Job): job is Match & { matchScore: number } {
  return "matchScore" in job && job.matchScore !== null;
}
