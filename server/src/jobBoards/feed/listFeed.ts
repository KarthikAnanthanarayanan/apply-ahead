import { z } from "zod";
import { countFeed, loadFeedRows } from "../../../../database/queries/feed.js";
import { countMatchViews } from "../../../../database/queries/matches.js";
import type { MatchCounts } from "./matchFeed.js";
import { type FeedJob, PAGE_SIZE, type Query, type Refused, pageAndNextCursor, readCursor, readJobFilters, toFeedJob } from "./shared.js";

// The last row of a page: [posted_at, job_id], newest first and this parses it
const CursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

// A visitor's page has the feed's total; a signed-in user's has every tab's counts. Both take the words and filters.
export type FeedPage = ({ ok: true; jobs: FeedJob[]; nextCursor: string | null } & ({ total: number } | { counts: MatchCounts })) | Refused;

// called by the list API to get jobs filter OR NO filter
export async function listFeed(query: Query, userId: string | null): Promise<FeedPage> {
  const filters = readJobFilters(query); // parses query into a postgres format
  if (!filters.ok) return filters;
  const cursor = readCursor(query, CursorSchema); // after is the next job (server sets 30 for 27-30)
  if (!cursor.ok) return cursor;

  const [rows, counted] = await Promise.all([
    loadFeedRows(filters.args, PAGE_SIZE + 1, cursor.after, userId),
    userId ? countMatchViews(userId, filters.args) : countFeed(filters.args),
  ]);
  const { page, nextCursor } = pageAndNextCursor(rows, (last) => [last.posted_at, last.job_id]);
  const jobs = page.map(toFeedJob);
  return typeof counted === "number" ? { ok: true, jobs, nextCursor, total: counted } : { ok: true, jobs, nextCursor, counts: counted };
}
