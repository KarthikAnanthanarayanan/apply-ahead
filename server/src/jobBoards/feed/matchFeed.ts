import { z } from "zod";
import { countMatchViews, loadMatchCards, loadMatchRows } from "../../../../database/queries/matches.js";
import { type Match, type MatchPage, PAGE_SIZE, type Query, pageAndNextCursor, readCursor, readJobFilters, toMatch } from "./shared.js";

// The last row of a page: [match_score, job_id], best first and this validates it
const CursorSchema = z.tuple([z.number().int().min(0).max(100), z.uuid()]);

// Yours: the user's matches not applied to, best score first, with every tab's count for the words and filters.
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

  const [rows, counts] = await Promise.all([
    load({ userId, view: "yours", limit: PAGE_SIZE + 1, after: cursor.after, filters: filters.args }),
    countViews(userId, filters.args),
  ]);
  const { page, nextCursor } = pageAndNextCursor(rows, (last) => [last.match_score, last.job_id]);
  return { ok: true, matches: page.map(toMatch), nextCursor, counts };
}

// The user's matches of these jobs, best first: the cards the live scoring stream sends as a run saves them.
export async function matchCards(userId: string, jobIds: string[]): Promise<Match[]> {
  return (await loadMatchCards(userId, jobIds)).map(toMatch);
}
