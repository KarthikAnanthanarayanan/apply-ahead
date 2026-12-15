import { z } from "zod";
import { countMatchViews, loadMatchRows } from "../../../../database/queries/matches.js";
import { type MatchPage, PAGE_SIZE, type Query, pageAndNextCursor, readCursor, readJobFilters, toMatch } from "./shared.js";

// The last row of a page: [applied_at, job_id], most recently applied first and validates it
const CursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

// Applied: the jobs the user has applied to, most recently applied first, with every tab's count for the words and filters.
export async function listApplied(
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
    load({ userId, view: "applied", limit: PAGE_SIZE + 1, after: cursor.after, filters: filters.args }),
    countViews(userId, filters.args),
  ]);
  const { page, nextCursor } = pageAndNextCursor(rows, (last) => [last.applied_at, last.job_id]);
  return { ok: true, matches: page.map(toMatch), nextCursor, counts };
}
