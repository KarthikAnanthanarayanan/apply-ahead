import { z } from "zod";
import { countMatchViews, loadMatchCards, loadMatchRows, type MatchRow } from "../../../../database/queries/matches.js";
import { type FeedJob, PAGE_SIZE, type Query, type Refused, pageAndNextCursor, readCursor, readJobFilters, toFeedJob } from "./shared.js";

// The last row of a page: [match_score, job_id], best first and this validates it
const CursorSchema = z.tuple([z.number().int().min(0).max(100), z.uuid()]);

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

export async function listYours(
  userId: string,
  query: Query,
  load: typeof loadMatchRows = loadMatchRows,
  countViews: typeof countMatchViews = countMatchViews,
): Promise<MatchPage> {
  const filters = readJobFilters(query);
  if (!filters.ok) return filters;
  const cursor = readCursor(query, CursorSchema);
  if (!cursor.ok) return cursor;

  // The counts take the filters but not the words, so the tabs' counts hold still while the user types.
  const { p_words: _words, ...filtersWithoutWords } = filters.args;
  const [rows, counts] = await Promise.all([
    load({ userId, view: "yours", limit: PAGE_SIZE + 1, after: cursor.after, filters: filters.args }),
    countViews(userId, filtersWithoutWords),
  ]);
  const { page, nextCursor } = pageAndNextCursor(rows, (last) => [last.match_score, last.job_id]);
  return { ok: true, matches: page.map(toMatch), nextCursor, counts };
}

// The user's matches of these jobs, best first: the cards the live scoring stream sends as a run saves them.
export async function matchCards(userId: string, jobIds: string[]): Promise<Match[]> {
  return (await loadMatchCards(userId, jobIds)).map(toMatch);
}

export function toMatch(row: MatchRow): Match {
  return { ...toFeedJob(row), matchScore: row.match_score, appliedAt: row.applied_at };
}
