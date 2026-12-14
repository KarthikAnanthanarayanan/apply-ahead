import { z } from "zod";
import { countMatchViews, loadMatchCards, loadMatchRows, type MatchCursor, type MatchRow } from "../../../../database/queries/matches.js";
import { validationMessage } from "../../shared/utils.js";
import { type FeedJob, PAGE_SIZE, type Query, type Refused, pageAndNextCursor, readCursor, readJobFilters, toFeedJob } from "./shared.js";

const ViewSchema = z.enum(["yours", "applied"]).default("yours");

// The last row of a page: [match_score, job_id], best first, or in the applied view [applied_at, job_id], newest first.
const ScoreCursorSchema = z.tuple([z.number().int().min(0).max(100), z.uuid()]);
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

// One page of one view of the user's matches with their jobs, and how many matches each view holds. view: "yours"
// (every match not applied to, best score first) or "applied" (most recently applied first).
export async function listMatches(
  userId: string,
  query: Query,
  load: typeof loadMatchRows = loadMatchRows,
  countViews: typeof countMatchViews = countMatchViews,
): Promise<MatchPage> {
  const filters = readJobFilters(query);
  if (!filters.ok) return filters;
  const view = ViewSchema.safeParse(query.view?.at(-1));
  if (!view.success) return { ok: false, reason: validationMessage(view.error) };
  const applied = view.data === "applied";
  const cursor = readCursor<MatchCursor>(query, applied ? AppliedCursorSchema : ScoreCursorSchema);
  if (!cursor.ok) return cursor;

  // The counts take the filters but not the words, so the tabs' counts hold still while the user types.
  const { p_words: _words, ...filtersWithoutWords } = filters.args;
  const [rows, counts] = await Promise.all([
    load({ userId, view: view.data, limit: PAGE_SIZE + 1, after: cursor.after, filters: filters.args }),
    countViews(userId, filtersWithoutWords),
  ]);
  const { page, nextCursor } = pageAndNextCursor(rows, (last) => [applied ? last.applied_at : last.match_score, last.job_id]);
  return { ok: true, matches: page.map(toMatch), nextCursor, counts };
}

// The user's matches of these jobs, best first: the cards the live scoring stream sends as a run saves them.
export async function matchCards(userId: string, jobIds: string[]): Promise<Match[]> {
  return (await loadMatchCards(userId, jobIds)).map(toMatch);
}

function toMatch(row: MatchRow): Match {
  return { ...toFeedJob(row), matchScore: row.match_score, appliedAt: row.applied_at };
}
