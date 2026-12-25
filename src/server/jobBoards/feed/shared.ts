import { z } from "zod";
import type { FeedRow, JobFilters } from "../../../database/queries/jobBoards/feed/feed.js";
import type { MatchRow } from "../../../database/queries/jobBoards/feed/matches.js";
import type { TailorAi } from "../../../database/queries/tailor/tailor.js";
import { STATE_NAMES, jobLocation } from "../ingest/parse/australianLocation.js";
import { EMPLOYMENT_TYPES, type EmploymentType, WORK_MODES, type WorkMode } from "../ingest/parse/workModeJobTypeAndDate.js";

// What the three feeds (listFeed.ts, matchFeed.ts, appliedFeed.ts) share: the page size, the filters and cursor in the
// query, the job and match cards, and the tabs' counts. The feeds don't call each other.

export const PAGE_SIZE = 30;

const MAX_WORDS = 8;
const MAX_QUERY_CHARS = 300;

const STATES = Object.keys(STATE_NAMES) as (keyof typeof STATE_NAMES)[];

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
  workMode: WorkMode | null;
  employmentType: EmploymentType | null;
  postedAt: string | null;
  tailoredIn: TailorAi | null; // the AI the user opened the job's Tailor prompt in
}

// The search words and filters in the query, a value no filter has (state=XYZ) left out:
// /jobs?q=Graduate C++&state=NSW&state=VIC&mode=hybrid
//   in:  { q: ["Graduate C++"], state: ["NSW", "VIC"], mode: ["hybrid"], type: undefined }
//   out: { words: ["(^|\\W)graduate", "(^|\\W)c\\+\\+"], states: ["New South Wales", "Victoria"], modes: ["hybrid"],
//          types: null }
export function readJobFilters(query: Query): JobFilters {
  // Split on spaces and punctuation, keeping words like C#, C++, .NET and Node.js.
  const words = [
    ...new Set(
      (query.q?.at(-1)?.slice(0, MAX_QUERY_CHARS) ?? "")
        .toLowerCase()
        .split(/[^\p{L}\p{N}+#.&'-]+/u)
        .map((word) => word.replace(/^[.'-]+|[.'-]+$/g, ""))
        .filter((word) => word.length > 0),
    ),
  ].slice(0, MAX_WORDS);
  const states = known(query.state, STATES);
  const modes = known(query.mode, WORK_MODES);
  const types = known(query.type, EMPLOYMENT_TYPES);
  return {
    // Each word at the start of a word: "art" finds "Art Director", not "Partner".
    ...(words.length
      ? {
          words: words.map(
            (word) =>
              `(^|\\W)${word === "intern" ? "intern(s|\\W|$)" : word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` +
              known([word.toUpperCase()], STATES)
                .map((code) => `|(^|\\W)${STATE_NAMES[code]}`)
                .join(""),
          ),
        }
      : {}),
    ...(states.length ? { states: states.map((code) => STATE_NAMES[code]) } : {}),
    ...(modes.length ? { modes } : {}),
    ...(types.length ? { types } : {}),
  };
}

// The values that are one of the filter's, in the query's order, at most as many as it has.
function known<T extends string>(values: string[] | undefined, allowed: readonly T[]): T[] {
  return (values ?? []).filter((value): value is T => allowed.includes(value as T)).slice(0, allowed.length);
}

export const cursorDate = z.iso.datetime({ offset: true }).regex(/^[1-9].{18}(\.\d{1,6})?(Z|[+-](0\d|1[0-4]):\d\d)$/);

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
  const nextCursor = rows.length > PAGE_SIZE && last ? Buffer.from(JSON.stringify(sortKeys(last))).toString("base64url") : null; // last row / cursor not nextCursor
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
    tailoredIn: row.tailored_in,
  };
}
