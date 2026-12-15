import { z } from "zod";
import type { FeedRow, JobFilters } from "../../../../database/queries/feed.js";
import type { MatchRow } from "../../../../database/queries/matches.js";
import { validationMessage } from "../../shared/utils.js";
import { STATE_NAMES, jobLocation } from "../ingest/parse/australianLocation.js";

// What the three feeds (listFeed.ts, matchFeed.ts, appliedFeed.ts) share: the page size, the filters and cursor in the
// query, the job and match cards, and the tabs' counts. The feeds don't call each other.

export const PAGE_SIZE = 30;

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

// The request's query: each name's values, in order.
export type Query = Record<string, string[] | undefined>;

export type Refused = { ok: false; reason: string };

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

// Read and output the filters in the zod defined format
// /jobs?q=Graduate C++&state=NSW&state=VIC&mode=hybrid
//   in:  { q: ["Graduate C++"], state: ["NSW", "VIC"], mode: ["hybrid"], type: undefined }
//   out: { ok: true, args: { p_words: ["(^|\\W)graduate", "(^|\\W)c\\+\\+"], p_states: ["New South Wales", "Victoria"],
//          p_modes: ["hybrid"], p_types: null } }
// Invalid input (state=XYZ) -> { ok: false, reason: "state must be one of NSW, VIC, ..." }
export function readJobFilters(query: Query): { ok: true; args: JobFilters } | Refused {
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

// The cursor in ?cursor=: the last row of the page before, as the schema reads it, or null on the first page.
export function readCursor<T>(query: Query, schema: z.ZodType<T>): { ok: true; after: T | null } | Refused {
  const cursor = query.cursor?.at(-1);
  if (cursor === undefined) return { ok: true, after: null };
  try {
    return { ok: true, after: schema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString())) };
  } catch {
    return { ok: false, reason: "cursor isn't valid." };
  }
}

// The page out of the rows loaded (one more than a page, to know whether another follows), and the next page's cursor:
// the page's last row, as sortKeys gives it.
export function pageAndNextCursor<Row>(rows: Row[], sortKeys: (row: Row) => unknown[]): { page: Row[]; nextCursor: string | null } {
  const page = rows.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  const nextCursor = rows.length > PAGE_SIZE && last ? Buffer.from(JSON.stringify(sortKeys(last))).toString("base64url") : null;
  return { page, nextCursor };
}

export interface Match extends FeedJob {
  matchScore: number | null; // null for a More roles job applied to before it was scored
  appliedAt: string | null;
}

export interface MatchCounts {
  yours: number;
  more: number;
  applied: number;
}

export type MatchPage = { ok: true; matches: Match[]; nextCursor: string | null; counts: MatchCounts } | Refused;

export function toMatch(row: MatchRow): Match {
  return { ...toFeedJob(row), matchScore: row.match_score, appliedAt: row.applied_at };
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
