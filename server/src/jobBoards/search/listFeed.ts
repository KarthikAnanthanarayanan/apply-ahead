import { z } from "zod";
import { type FeedRow, type JobFilters, countFeed, loadFeedRows } from "../../../../database/queries/feed.js";
import { validationMessage } from "../../shared/utils.js";
import { STATE_NAMES, jobLocation } from "../ingest/parse/australianLocation.js";

const MAX_WORDS = 8;

// jobs.state holds full names; the page sends codes.
const STATES = Object.keys(STATE_NAMES) as (keyof typeof STATE_NAMES)[];
const MODES = ["on_site", "hybrid", "remote"] as const;
const TYPES = ["internship", "graduate", "full_time", "part_time", "contract", "casual"] as const;

const FiltersSchema = z.object({
  q: z.string().max(300, { message: "q can be at most 300 characters." }).optional(),
  state: z.array(z.enum(STATES)).max(STATES.length),
  mode: z.array(z.enum(MODES)).max(MODES.length),
  type: z.array(z.enum(TYPES)).max(TYPES.length),
});

export interface FeedJob {
  jobId: string;
  title: string;
  company: string | null;
  city: string | null;
  state: string | null;
  location: string | null; // what the card shows; null shows nothing
  pay: string | null; // as the ad writes it: "$78,000 - $85,000 + super", "$40/hr"; null when it doesn't say
  applyUrl: string | null;
  workMode: string | null;
  employmentType: string | null;
  postedAt: string | null;
  isFresh: boolean; // one of the 20 open jobs posted most recently
  listing: boolean; // Apply opens the role's listing on a job site, not the employer's own page
}

// A page's ?limit=; the match list shares it.
export const pageLimit = (fallback: number) => z.coerce.number().int().min(1).max(100).default(fallback);

const FeedQuerySchema = z.object({ limit: pageLimit(30), cursor: z.string().optional() });

// The last row of a page: [posted_at, job_id], newest first.
const CursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

// total: null for a user's ungraded jobs, which aren't counted.
export type FeedPage = { ok: true; jobs: FeedJob[]; nextCursor: string | null; total: number | null } | { ok: false; reason: string };

// excludeUser: list the jobs not graded for this user, their More roles, instead of every job.
export async function listFeed(query: Record<string, string[] | undefined>, excludeUser: string | null = null): Promise<FeedPage> {
  const parsed = FeedQuerySchema.safeParse({ limit: query.limit?.at(-1), cursor: query.cursor?.at(-1) });
  if (!parsed.success) return { ok: false, reason: validationMessage(parsed.error) };
  const filters = readJobFilters(query);
  if (!filters.ok) return filters;
  const { limit, cursor } = parsed.data;

  let after: z.infer<typeof CursorSchema> | null = null;
  if (cursor !== undefined) {
    try {
      after = CursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
    } catch {
      return { ok: false, reason: "cursor isn't valid." };
    }
  }

  const [rows, total] = await Promise.all([
    loadFeedRows(filters.args, limit + 1, after, excludeUser),
    excludeUser ? null : countFeed(filters.args),
  ]);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    ok: true,
    jobs: page.map((row) => toFeedJob(row, row.listing)),
    nextCursor: rows.length > limit && last ? Buffer.from(JSON.stringify([last.posted_at, last.job_id])).toString("base64url") : null,
    total,
  };
}

// The keyword filter in ?q= (every word must start a word of the job's title or company name), and the job filters in ?state=,
// ?mode= and ?type=, each repeated for each value on: any value of one passes, and every filter given must pass.
export function readJobFilters(
  query: Record<string, string[] | undefined>,
): { ok: true; args: JobFilters } | { ok: false; reason: string } {
  const parsed = FiltersSchema.safeParse({ q: query.q?.at(-1), state: query.state ?? [], mode: query.mode ?? [], type: query.type ?? [] });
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

export function toFeedJob(row: FeedRow, listing: boolean): FeedJob {
  return {
    jobId: row.job_id,
    title: row.title,
    company: row.company,
    city: row.city?.trim() || null,
    state: row.state?.trim() || null,
    location: jobLocation(row.city, row.state, row.work_mode === "remote"),
    pay: row.pay,
    applyUrl: row.apply_url,
    workMode: row.work_mode,
    employmentType: row.employment_type,
    postedAt: row.posted_at,
    isFresh: row.is_fresh,
    listing,
  };
}
