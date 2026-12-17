import { z } from "zod";
import { loadAppliedRows } from "../../../database/queries/jobBoards/feed/apply.js";
import { countMatchViews } from "../../../database/queries/jobBoards/feed/matches.js";
import { type MatchPage, PAGE_SIZE, type Query, pageAndNextCursor, readCursor, readJobFilters, toMatch } from "./shared.js";

// The last row of a page: [applied_at, job_id], most recently applied first, and this parses it
const CursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

// Applied: the jobs the user has applied to, most recently applied first, with every tab's count for the words and filters.
export async function listApplied(userId: string, query: Query): Promise<MatchPage> {
  const filters = readJobFilters(query);
  const cursor = readCursor(query, CursorSchema);
  if (!cursor.ok) return cursor;

  const [rows, counts] = await Promise.all([
    loadAppliedRows(filters, PAGE_SIZE + 1, cursor.after, userId),
    countMatchViews(userId, filters),
  ]);
  const { page, nextCursor } = pageAndNextCursor(rows, (last) => [last.applied_at, last.job_id]);
  return { ok: true, matches: page.map(toMatch), nextCursor, counts };
}
