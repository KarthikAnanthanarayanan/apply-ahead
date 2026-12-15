import { z } from "zod";
import { countFeed, loadFeedRows } from "../../../../database/queries/feed.js";
import { type FeedJob, PAGE_SIZE, type Query, type Refused, pageAndNextCursor, readCursor, readJobFilters, toFeedJob } from "./shared.js";

// The last row of a page: [posted_at, job_id], newest first and this parses it
const CursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

// total: null for a user's ungraded jobs, which aren't counted.
export type FeedPage = { ok: true; jobs: FeedJob[]; nextCursor: string | null; total: number | null } | Refused;

// called by the list API to get jobs filter OR NO filter
export async function listFeed(query: Query, excludeUser: string | null = null): Promise<FeedPage> {
  const filters = readJobFilters(query); // parses query into a postgres format
  if (!filters.ok) return filters;
  const cursor = readCursor(query, CursorSchema); // after is the next job (server sets 30 for 27-30)
  if (!cursor.ok) return cursor;

  const [rows, total] = await Promise.all([
    loadFeedRows(filters.args, PAGE_SIZE + 1, cursor.after, excludeUser),
    excludeUser ? null : countFeed(filters.args),
  ]);
  const { page, nextCursor } = pageAndNextCursor(rows, (last) => [last.posted_at, last.job_id]);
  return {
    ok: true,
    jobs: page.map(toFeedJob),
    nextCursor,
    total, // for display and is the amount of jobs matching the current search filters (not just the 30 jobs returned)
  };
}
