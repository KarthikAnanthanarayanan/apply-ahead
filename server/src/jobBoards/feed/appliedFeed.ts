import { z } from "zod";
import { countMatchViews, loadMatchRows } from "../../../../database/queries/matches.js";
import { type MatchPage, listMatchView } from "./matchFeed.js";
import type { Query } from "./shared.js";

// The last row of a page: [applied_at, job_id], most recently applied first and validates it
const CursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

export function listApplied(
  userId: string,
  query: Query,
  load: typeof loadMatchRows = loadMatchRows,
  countViews: typeof countMatchViews = countMatchViews,
): Promise<MatchPage> {
  return listMatchView(userId, query, "applied", CursorSchema, load, countViews);
}
