import { z } from "zod";
import { countMatchViews, loadMatchCards, loadMatchRows, type MatchCursor, type MatchRow } from "../../../database/queries/matches.js";
import { validationMessage } from "../shared/utils.js";
import { type FeedJob, readJobFilters, toFeedJob } from "../jobBoards/search/listFeed.js";

const MatchQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().optional(),
  view: z.enum(["open", "yours", "applied"], { message: 'view must be "open", "yours" or "applied".' }).default("open"),
});

// A cursor is the page's last row, bounded like job_matches' columns so a forged one is refused here, not in Postgres.
const Timestamp = z.iso.datetime({ offset: true }).refine((at) => !at.startsWith("0000") && !/[+-](1[6-9]|[2-9]\d):?\d\d$/.test(at));
const OpenCursorSchema = z.tuple([z.number().int().min(0).max(100), z.uuid()]);
const AppliedCursorSchema = z.tuple([z.literal("applied"), Timestamp, z.uuid()]);

export interface Match extends FeedJob {
  matchScore: number | null; // null for a More roles job applied to before it was scored
  appliedAt: string | null;
}

export interface MatchCounts {
  yours: number;
  more: number;
  applied: number;
}

export type MatchPage = { ok: true; matches: Match[]; nextCursor: string | null; counts: MatchCounts } | { ok: false; reason: string };

// One page of one view of the user's matches with their jobs, and how many matches each view holds. view: "open" or
// "yours" (every match not applied to, best score first) or "applied" (most recently applied first).
export async function listMatches(
  userId: string,
  query: unknown,
  filterQuery: Record<string, string[] | undefined>,
  load: typeof loadMatchRows = loadMatchRows,
  countViews: typeof countMatchViews = countMatchViews,
): Promise<MatchPage> {
  const parsed = MatchQuerySchema.safeParse(query);
  if (!parsed.success) return { ok: false, reason: validationMessage(parsed.error) };
  const { limit, cursor, view } = parsed.data;
  const filters = readJobFilters(filterQuery);
  if (!filters.ok) return filters;

  let after: MatchCursor | null = null;
  if (cursor !== undefined) {
    let value: unknown;
    try {
      value = JSON.parse(Buffer.from(cursor, "base64url").toString());
    } catch {
      return { ok: false, reason: "cursor isn't valid." };
    }
    const applied = AppliedCursorSchema.safeParse(value);
    const open = OpenCursorSchema.safeParse(value);
    if (view === "applied" && applied.success) after = { appliedAt: applied.data[1], jobId: applied.data[2] };
    else if (view !== "applied" && open.success) after = { score: open.data[0], jobId: open.data[1] };
    else return { ok: false, reason: "cursor isn't valid." };
  }

  // One more than the page, to know whether another page follows. The counts take the filters but not the words, so the
  // tabs' counts hold still while the user types.
  const { p_words: _words, ...filtersWithoutWords } = filters.args;
  const [rows, counts] = await Promise.all([
    load({ userId, view, limit: limit + 1, after, filters: filters.args }),
    countViews(userId, filtersWithoutWords),
  ]);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  let nextCursor: string | null = null;
  if (rows.length > limit && last) {
    const next = view === "applied" ? ["applied", last.applied_at, last.job_id] : [last.match_score, last.job_id];
    nextCursor = Buffer.from(JSON.stringify(next)).toString("base64url");
  }
  return {
    ok: true,
    matches: page.map(toMatch),
    nextCursor,
    counts,
  };
}

// The user's matches of these jobs, best first: the cards the live scoring stream sends as a run saves them.
export async function matchCards(userId: string, jobIds: string[]): Promise<Match[]> {
  return (await loadMatchCards(userId, jobIds)).map(toMatch);
}

function toMatch(row: MatchRow): Match {
  return { ...toFeedJob(row), matchScore: row.match_score, appliedAt: row.applied_at };
}
