import { z } from "zod";
import { type FeedRow, type JobFilters, countFeed, loadFeedRows } from "../../../../database/queries/feed.js";
import { validationMessage } from "../../shared/utils.js";
import { STATE_NAMES, jobLocation } from "../ingest/parse/australianLocation.js";

const MAX_WORDS = 8;

// need to convert those types to an array as zod needs them
const STATES = Object.keys(STATE_NAMES) as (keyof typeof STATE_NAMES)[];
const MODES = ["on_site", "hybrid", "remote"] as const;
const TYPES = ["internship", "graduate", "full_time", "part_time", "contract", "casual"] as const;

// object that is passed into filter (text + fitlers)
const FiltersSchema = z.object({
  q: z.string().max(300).optional(), // search box text
  state: z.array(z.enum(STATES)).max(STATES.length).default([]),
  mode: z.array(z.enum(MODES)).max(MODES.length).default([]), // can be any number of filters as an array | it has to be in the array | max array length
  type: z.array(z.enum(TYPES)).max(TYPES.length).default([]),
});

export interface FeedJob {
  jobId: string;
  title: string;
  company: string | null;
  location: string | null; // what the card shows; null shows nothing
  pay: string | null; // as the ad writes it: "$78,000 - $85,000 + super", "$40/hr"; null when it doesn't say
  applyUrl: string | null;
  workMode: string | null;
  employmentType: string | null;
  postedAt: string | null;
}

const PAGE_SIZE = 30;

// The last row of a page: [posted_at, job_id], newest first.
const CursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

// total: null for a user's ungraded jobs, which aren't counted.
export type FeedPage = { ok: true; jobs: FeedJob[]; nextCursor: string | null; total: number | null } | { ok: false; reason: string };

// called by the list API to get jobs filter OR NO filter
export async function listFeed(query: Record<string, string[] | undefined>, excludeUser: string | null = null): Promise<FeedPage> {
  const filters = readJobFilters(query); // parses query into a postgres format
  if (!filters.ok) return filters;

  const cursor = query.cursor?.at(-1);
  let after: z.infer<typeof CursorSchema> | null = null;
  if (cursor !== undefined) {
    try {
      after = CursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString())); // after is the next job (server sets 30 for 27-30)
    } catch {
      return { ok: false, reason: "cursor isn't valid." };
    }
  }

  const [rows, total] = await Promise.all([
    loadFeedRows(filters.args, PAGE_SIZE + 1, after, excludeUser),
    excludeUser ? null : countFeed(filters.args),
  ]);
  const page = rows.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return {
    ok: true,
    jobs: page.map(toFeedJob),
    nextCursor: rows.length > PAGE_SIZE && last ? Buffer.from(JSON.stringify([last.posted_at, last.job_id])).toString("base64url") : null,
    total, // for display and is the amount of jobs matching the current search filters (not just the 30 jobs returned)
  };
}

// Read and output the filters in the zod defined format
// /jobs?q=Graduate C++&state=NSW&state=VIC&mode=hybrid
//   in:  { q: ["Graduate C++"], state: ["NSW", "VIC"], mode: ["hybrid"], type: undefined }
//   out: { ok: true, args: { p_words: ["(^|\\W)graduate", "(^|\\W)c\\+\\+"], p_states: ["New South Wales", "Victoria"],
//          p_modes: ["hybrid"], p_types: null } }
// Invalid input (state=XYZ) -> { ok: false, reason: "state must be one of NSW, VIC, ..." }
export function readJobFilters(
  query: Record<string, string[] | undefined>,
): { ok: true; args: JobFilters } | { ok: false; reason: string } {
  const parsed = FiltersSchema.safeParse({ q: query.q?.at(-1), state: query.state, mode: query.mode, type: query.type });
  if (!parsed.success) return { ok: false, reason: validationMessage(parsed.error) };
  // Split on spaces and punctuation, keeping words like C#, C++, .NET and Node.js.
  const words = [
    ...new Set(
      (parsed.data.q ?? "")
        .toLowerCase()
        .split(/[^\p{L}\p{N}+#.&'-]+/u)
        .map((word) => word.replace(/^[.'-]+|[.'-]+$/g, ""))
        .filter((word) => word.length > 0),
    ),
  ].slice(0, MAX_WORDS);
  const { state, mode, type } = parsed.data;
  const args: JobFilters = {
    // Each word at the start of a word: "art" finds "Art Director", not "Partner".
    p_words: words.length ? words.map((word) => `(^|\\W)${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) : null,
    p_states: state.length ? state.map((code) => STATE_NAMES[code]) : null,
    p_modes: mode.length ? mode : null,
    p_types: type.length ? type : null,
  };
  return { ok: true, args };
}

export function toFeedJob(row: FeedRow): FeedJob {
  return {
    jobId: row.job_id,
    title: row.title,
    company: row.company,
    location: jobLocation(row.city, row.state, row.work_mode === "remote"),
    pay: row.pay,
    applyUrl: row.apply_url,
    workMode: row.work_mode,
    employmentType: row.employment_type,
    postedAt: row.posted_at,
  };
}
