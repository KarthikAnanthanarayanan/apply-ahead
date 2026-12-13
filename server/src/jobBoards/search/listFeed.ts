import { z } from "zod";
import { type JobFilterArgs, countFeed, loadFeedRows, loadListedJobIds } from "../../../../database/queries/feed.js";
import { validationMessage } from "../../shared/utils.js";
import { STATE_NAMES, jobLocation } from "../ingest/parse/location.js";
import { payLabel, readJobFacts } from "../ingest/parse/facts.js";

const MAX_WORDS = 8;

// jobs.state holds full names; the page sends codes.
const STATES = Object.keys(STATE_NAMES) as (keyof typeof STATE_NAMES)[];
const MODES = ["on_site", "hybrid", "remote"] as const;
const TYPES = ["internship", "graduate", "full_time", "part_time", "contract", "casual"] as const;

const FiltersSchema = z.object({
  q: z.string().max(300, { message: "q can be at most 300 characters." }).optional(),
  state: z.array(z.enum(STATES, { message: `state must be one of ${STATES.join(", ")}.` })).max(STATES.length),
  mode: z.array(z.enum(MODES, { message: `mode must be one of ${MODES.join(", ")}.` })).max(MODES.length),
  type: z.array(z.enum(TYPES, { message: `type must be one of ${TYPES.join(", ")}.` })).max(TYPES.length),
});

// The keyword filter in ?q= (every word must start a word of the job's title or company name), and the job filters in ?state=,
// ?mode= and ?type=, each repeated for each value on: any value of one passes, and every filter given must pass.
export function readJobFilters(
  query: Record<string, string[] | undefined>,
): { ok: true; args: JobFilterArgs; key: string } | { ok: false; reason: string } {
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
  const args: JobFilterArgs = {
    // Each word at the start of a word: "art" finds "Art Director", not "Partner".
    p_words: words.length ? words.map((word) => `(^|\\W)${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) : null,
    p_states: state.length ? [...new Set(state)].sort().map((code) => STATE_NAMES[code]) : null,
    p_modes: mode.length ? [...new Set(mode)].sort() : null,
    p_types: type.length ? [...new Set(type)].sort() : null,
  };
  return { ok: true, args, key: JSON.stringify(args) };
}

// What a job card shows besides its title, employer and tags: where it is, what it pays and its employer's logo, from a
// listed job's row as the feed and the match lists return it.
export function cardDetails(row: {
  city: string | null;
  state: string | null;
  work_mode: string | null;
  pay: unknown; // raw_data.facts.pay
  logo: string | null; // the logo's path in the logos bucket, or a board's own logo's https URL
}): { location: string | null; pay: string | null; logoUrl: string | null } {
  return {
    location: jobLocation(row.city, row.state, row.work_mode === "remote"),
    pay: payLabel(readJobFacts({ pay: row.pay }).pay),
    // A board's logo as it is, else the logo's address in the public logos bucket.
    logoUrl: row.logo?.startsWith("https://")
      ? row.logo
      : row.logo
        ? `${process.env.SUPABASE_URL?.replace(/\/+$/, "")}/storage/v1/object/public/logos/${encodeURI(row.logo)}`
        : null,
  };
}

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

const FeedQuerySchema = z.object({
  limit: z.coerce
    .number({ message: "limit must be a number." })
    .int({ message: "limit must be a whole number." })
    .min(1, { message: "limit must be at least 1." })
    .max(MAX_LIMIT, { message: `limit must be at most ${MAX_LIMIT}.` })
    .default(DEFAULT_LIMIT),
  cursor: z.string().optional(),
});

// The last row of a page: [posted_at, job_id], newest first.
const CursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

// total: null for a user's ungraded jobs, which aren't counted.
export type FeedPage =
  | {
      ok: true;
      jobs: {
        jobId: string;
        title: string;
        company: string | null;
        city: string | null;
        state: string | null;
        location: string | null;
        pay: string | null; // "$78k–$85k", "$40/hr"; null when the ad doesn't say
        logoUrl: string | null;
        applyUrl: string | null;
        workMode: string | null;
        employmentType: string | null;
        postedAt: string | null;
        isFresh: boolean; // one of the 20 open jobs posted most recently
        listing: boolean; // Apply opens the role's listing on a job site, not the employer's own page
      }[];
      nextCursor: string | null;
      total: number | null;
    }
  | { ok: false; reason: string };

const counts = new Map<string, { at: number; total: number }>();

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

  // Each set of filters is counted once in ten minutes, for the last 200 sets asked for.
  const cached = counts.get(filters.key);
  const counted = cached && Date.now() - cached.at < 10 * 60_000 ? cached.total : null;
  const [rows, total] = await Promise.all([
    loadFeedRows(filters.args, limit + 1, after, excludeUser),
    excludeUser ? null : (counted ?? countFeed(filters.args)),
  ]);
  if (!excludeUser && counted === null && total !== null) {
    counts.set(filters.key, { at: Date.now(), total });
    if (counts.size > 200) counts.delete(counts.keys().next().value!);
  }
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const listed = await loadListedJobIds(page.map((row) => row.job_id));
  return {
    ok: true,
    jobs: page.map((row) => ({
      jobId: row.job_id,
      title: row.title,
      company: row.company,
      city: row.city?.trim() || null,
      state: row.state?.trim() || null,
      ...cardDetails(row),
      applyUrl: row.apply_url,
      workMode: row.work_mode,
      employmentType: row.employment_type,
      postedAt: row.posted_at,
      isFresh: row.is_fresh,
      listing: listed.has(row.job_id),
    })),
    nextCursor: rows.length > limit && last ? Buffer.from(JSON.stringify([last.posted_at, last.job_id])).toString("base64url") : null,
    total,
  };
}

// Whether a request asks for the visitor feed's first page as the frontend first asks for it: no keywords, no cursor and
// the default limit. That page is the same for every visitor, so it's served from cachedFirstPage.
export function isFirstPage(query: Record<string, string[] | undefined>): boolean {
  return Object.entries(query).every(([key, values]) => {
    const value = values?.at(-1);
    if (value === undefined) return true;
    if (key === "q") return value.trim() === "";
    return key === "limit" && Number(value) === DEFAULT_LIMIT;
  });
}

let firstPage: { at: number; page: Promise<FeedPage> } | null = null;
let rebuilding = false;

// The visitor feed's first page, built once and kept: after a minute the page kept is still served while a new one is
// built in the background, so a visitor never waits on the database for it. A build that fails isn't kept.
export function cachedFirstPage(): Promise<FeedPage> {
  if (firstPage && (Date.now() - firstPage.at <= 60_000 || rebuilding)) return firstPage.page;
  const page = listFeed({}).then((built) => {
    if (!built.ok) throw new Error(built.reason);
    return built;
  });
  if (!firstPage) {
    firstPage = { at: Date.now(), page };
    page.catch(() => {
      if (firstPage?.page === page) firstPage = null;
    });
    return page;
  }
  rebuilding = true;
  page
    .then((built) => (firstPage = { at: Date.now(), page: Promise.resolve(built) }))
    .catch((err: unknown) => console.warn(`Rebuilding the feed's first page failed: ${err instanceof Error ? err.message : String(err)}`))
    .finally(() => (rebuilding = false));
  return firstPage.page;
}
