import { z } from "zod";
import { countMatchViews, loadMatchCards, loadMatchRows, type MatchRow, type MatchView } from "../../../../database/queries/matches.js";
import { type FeedJob, PAGE_SIZE, type Query, type Refused, pageAndNextCursor, readCursor, readJobFilters, toFeedJob } from "./shared.js";

// The last row of a Yours page: [match_score, job_id], best first, and this validates it
const YoursCursorSchema = z.tuple([z.number().int().min(0).max(100), z.uuid()]);
// The last row of an Applied page: [applied_at, job_id], most recently applied first, and this validates it
const AppliedCursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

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

export function listYours(
  userId: string,
  query: Query,
  load: typeof loadMatchRows = loadMatchRows,
  countViews: typeof countMatchViews = countMatchViews,
): Promise<MatchPage> {
  return listMatchView(userId, query, "yours", YoursCursorSchema, load, countViews);
}

export function listApplied(
  userId: string,
  query: Query,
  load: typeof loadMatchRows = loadMatchRows,
  countViews: typeof countMatchViews = countMatchViews,
): Promise<MatchPage> {
  return listMatchView(userId, query, "applied", AppliedCursorSchema, load, countViews);
}

async function listMatchView(
  userId: string,
  query: Query,
  view: MatchView,
  cursorSchema: z.ZodType<[number | string, string]>,
  load: typeof loadMatchRows,
  countViews: typeof countMatchViews,
): Promise<MatchPage> {
  const filters = readJobFilters(query);
  if (!filters.ok) return filters;
  const cursor = readCursor(query, cursorSchema);
  if (!cursor.ok) return cursor;

  // The counts take the filters but not the words, so the tabs' counts hold still while the user types.
  const { p_words: _words, ...filtersWithoutWords } = filters.args;
  const [rows, counts] = await Promise.all([
    load({ userId, view, limit: PAGE_SIZE + 1, after: cursor.after, filters: filters.args }),
    countViews(userId, filtersWithoutWords),
  ]);
  const { page, nextCursor } = pageAndNextCursor(rows, (last) => [view === "yours" ? last.match_score : last.applied_at, last.job_id]);
  return { ok: true, matches: page.map(toMatch), nextCursor, counts };
}

// The user's matches of these jobs, best first: the cards the live scoring stream sends as a run saves them.
export async function matchCards(userId: string, jobIds: string[]): Promise<Match[]> {
  return (await loadMatchCards(userId, jobIds)).map(toMatch);
}

function toMatch(row: MatchRow): Match {
  return { ...toFeedJob(row), matchScore: row.match_score, appliedAt: row.applied_at };
}
