import { z } from "zod";
import { countMatchViews, loadMatchCards, loadMatchRows, type MatchCursor, type MatchRow } from "../../../../database/queries/matches.js";
import { validationMessage } from "../../shared/utils.js";
import { type FeedJob, readJobFilters, toFeedJob } from "./listFeed.js";

const PAGE_SIZE = 30;

const ViewSchema = z.enum(["open", "yours", "applied"]).default("open");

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

export type MatchPage = { ok: true; matches: Match[]; nextCursor: string | null; counts: MatchCounts } | { ok: false; reason: string };

// One page of one view of the user's matches with their jobs, and how many matches each view holds. view: "open" or
// "yours" (every match not applied to, best score first) or "applied" (most recently applied first).
export async function listMatches(
  userId: string,
  query: Record<string, string[] | undefined>,
  load: typeof loadMatchRows = loadMatchRows,
  countViews: typeof countMatchViews = countMatchViews,
): Promise<MatchPage> {
  const filters = readJobFilters(query);
  if (!filters.ok) return filters;
  const view = ViewSchema.safeParse(query.view?.at(-1));
  if (!view.success) return { ok: false, reason: validationMessage(view.error) };

  const cursor = query.cursor?.at(-1);
  let after: MatchCursor | null = null;
  if (cursor !== undefined) {
    try {
      const previousRow = JSON.parse(Buffer.from(cursor, "base64url").toString());
      if (view.data === "applied") {
        const [appliedAt, jobId] = AppliedCursorSchema.parse(previousRow);
        after = { appliedAt, jobId };
      } else {
        const [score, jobId] = ScoreCursorSchema.parse(previousRow);
        after = { score, jobId };
      }
    } catch {
      return { ok: false, reason: "cursor isn't valid." };
    }
  }

  // The counts take the filters but not the words, so the tabs' counts hold still while the user types.
  const { p_words: _words, ...filtersWithoutWords } = filters.args;
  const [rows, counts] = await Promise.all([
    load({ userId, view: view.data, limit: PAGE_SIZE + 1, after, filters: filters.args }),
    countViews(userId, filtersWithoutWords),
  ]);
  const page = rows.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  const next = last && (view.data === "applied" ? [last.applied_at, last.job_id] : [last.match_score, last.job_id]);
  return {
    ok: true,
    matches: page.map(toMatch),
    nextCursor: rows.length > PAGE_SIZE && next ? Buffer.from(JSON.stringify(next)).toString("base64url") : null,
    counts,
  };
}

// The user's matches of these jobs, best first: the cards the live scoring stream sends as a run saves them.
export async function matchCards(userId: string, jobIds: string[]): Promise<Match[]> {
  return (await loadMatchCards(userId, jobIds)).map(toMatch);
}

function toMatch(row: MatchRow): Match {
  return { ...toFeedJob(row), matchScore: row.match_score, appliedAt: row.applied_at };
}
