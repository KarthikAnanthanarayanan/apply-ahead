export type WorkMode = "on_site" | "hybrid" | "remote";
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
  tailoredIn?: "claude" | "chatgpt" | null; // the AI the user opened the job's Tailor prompt in
}

export interface Stats {
  jobs: number;
  employers: number;
  workModes: WorkMode[]; // the work modes and employment types some job has: the filters offer only those
  employmentTypes: EmploymentType[];
}
