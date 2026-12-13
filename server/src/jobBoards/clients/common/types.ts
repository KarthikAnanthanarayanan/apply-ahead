import type { JobMetadata } from "../../ingest/parse/metadata.js";

const JOB_BOARDS = [
  "greenhouse",
  "lever",
  "ashby",
  "workday",
  "workable",
  "teamtailor",
  "bamboohr",
  "smartrecruiters",
  "rippling",
  "jobadder",
  "oracle",
  "prosple",
] as const;
export type JobBoard = (typeof JOB_BOARDS)[number];

export interface AtsJob {
  boardJobId: string;
  title: string;
  city: string | null;
  state: string | null;
  country: string | null; // "Australia", or null when the job is outside Australia
  metadata: JobMetadata; // work mode, job type and posting date, from withMetadata
  applyUrl: string | null;
  raw: Record<string, unknown>;
  // When the board says the job was last updated, else when it was posted, else null (see jobDate).
  // Only ingestion fills a missing date.
  updatedAt: string | null;
  // The employer, for a board that lists many (Prosple): saved as the job's company name instead of the board's;
  // null when the board names none.
  companyName?: string | null;
}

export type FetchJobsResult =
  // companyName: the company's name as the board's API gives it ("Bellroy"), when it gives one.
  { ok: true; jobs: AtsJob[]; companyName?: string | null } | { ok: false; reason: string; status?: number };

// A job's description HTML from its detail page, for boards whose listing has none. null when the page has none.
export type FetchDescriptionResult = { ok: true; description: string | null } | { ok: false; reason: string; status?: number };
