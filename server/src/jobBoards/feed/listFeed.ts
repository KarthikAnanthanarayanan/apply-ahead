import { z } from "zod";
import { countFeed, loadFeedRows } from "../../../../database/queries/feed.js";
import { countMatchViews } from "../../../../database/queries/matches.js";
import {
  type FeedJob,
  type MatchCounts,
  PAGE_SIZE,
  type Query,
  type Refused,
  pageAndNextCursor,
  readCursor,
  readJobFilters,
  toFeedJob,
} from "./shared.js";

// The last row of a page: [posted_at, job_id], newest first, and this parses it
const CursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

// A visitor's page has the feed's total; a signed-in user's has every tab's counts. Both take the words and filters.
export type FeedPage = ({ ok: true; jobs: FeedJob[]; nextCursor: string | null } & ({ total: number } | { counts: MatchCounts })) | Refused;

// More: every open job for a visitor, the jobs not matched to a signed-in user, newest first, with the total or every tab's count.
export async function listFeed(userId: string | null, query: Query): Promise<FeedPage> {
  const filters = readJobFilters(query);
  if (!filters.ok) return filters;
  const cursor = readCursor(query, CursorSchema);
  if (!cursor.ok) return cursor;

  const [rows, counted] = await Promise.all([
    loadFeedRows(filters.args, PAGE_SIZE + 1, cursor.after, userId),
    userId ? countMatchViews(userId, filters.args) : countFeed(filters.args),
  ]);
  const { page, nextCursor } = pageAndNextCursor(rows, (last) => [last.posted_at, last.job_id]);
  return {
    ok: true,
    jobs: page.map(toFeedJob),
    nextCursor,
    ...(userId ? { counts: counted as MatchCounts } : { total: counted as number }),
  };
}
