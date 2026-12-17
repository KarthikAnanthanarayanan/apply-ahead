import { z } from "zod";
import { countMatchViews, loadMatchRows } from "../../../database/queries/jobBoards/feed/matches.js";
import { type MatchPage, PAGE_SIZE, type Query, pageAndNextCursor, readCursor, readJobFilters, toMatch } from "./shared.js";

// The last row of a page: [match_score, job_id], best first, and this parses it
const CursorSchema = z.tuple([z.number().int().min(0).max(100), z.uuid()]);

// Yours: the user's matches not applied to, best score first, with every tab's count for the words and filters.
export async function listYours(userId: string, query: Query): Promise<MatchPage> {
  const filters = readJobFilters(query);
  const cursor = readCursor(query, CursorSchema);
  if (!cursor.ok) return cursor;

  const [rows, counts] = await Promise.all([
    loadMatchRows({ userId, view: "yours", limit: PAGE_SIZE + 1, after: cursor.after, filters }),
    countMatchViews(userId, filters),
  ]);
  const { page, nextCursor } = pageAndNextCursor(rows, (last) => [last.match_score, last.job_id]);
  return { ok: true, matches: page.map(toMatch), nextCursor, counts };
}
