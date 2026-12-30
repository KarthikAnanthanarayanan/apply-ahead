import type { JobMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";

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

export type FetchFailed = { ok: false; reason: string; status?: number };

export interface FetchedJob {
  boardJobId: string;
  title: string;
  city: string | null;
  state: string | null;
  country: string | null; // "Australia", or null when the job is outside Australia
  metadata: JobMetadata; // work mode, job type and posting date, from withMetadata
  applyUrl: string | null;
  raw: Record<string, unknown>;
  updatedAt: string | null; // the board's last-updated date, else its posting date (latestDate); ingest fills a missing one
  companyName?: string | null; // the employer, on a board that lists many (Prosple); null when it names none
  pay?: string | null; // the pay the board's API states (Prosple); other boards' pay is read from the ad when the job is saved
}

export type FetchJobsResult =
  // companyName: the company's name as the board's API gives it ("Bellroy"), when it gives one.
  { ok: true; jobs: FetchedJob[]; companyName?: string | null; partial?: boolean; unplacedIds?: string[] } | FetchFailed;

// A job's description HTML from its detail page, for boards whose listing has none. null when the page has none.
export type FetchDescriptionResult = { ok: true; description: string | null; overseas?: boolean } | FetchFailed;
