import { useCallback, useMemo, useState } from "react";
import { request } from "../../../api/client";
import { isMatch, type EmploymentType, type Job, type Match, type MatchCounts, type Tab, type WorkMode } from "../../../api/jobs";
import { readClicks } from "../../auth/helpers/storage";

export const countFormatter = (n: number) => n.toLocaleString("en-AU");

export function initialsOf(name: string | null | undefined, fallback: string): string {
  const words = (name ?? "").split(/\s+/).filter(Boolean);
  const letters = words
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join("");
  return letters || fallback;
}

export function webLink(url: string | null): string | null {
  const link = url?.trim() ?? "";
  return /^https?:\/\//i.test(link) ? link : null;
}

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  internship: "Internship",
  graduate: "Graduate program",
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Fixed-term",
  casual: "Casual",
};

export const WORK_MODE_LABELS: Record<WorkMode, string> = { on_site: "On-site", hybrid: "Hybrid", remote: "Remote" };

export const STATE_CODES = ["NSW", "VIC", "QLD", "SA", "WA", "TAS", "ACT", "NT"] as const;
type StateCode = (typeof STATE_CODES)[number];
const STATE_NAMES: Record<StateCode, string> = {
  NSW: "New South Wales",
  VIC: "Victoria",
  QLD: "Queensland",
  SA: "South Australia",
  WA: "Western Australia",
  TAS: "Tasmania",
  ACT: "Australian Capital Territory",
  NT: "Northern Territory",
};
export const WORK_MODES = Object.keys(WORK_MODE_LABELS) as WorkMode[];
export const EMPLOYMENT_TYPES: EmploymentType[] = ["full_time", "part_time", "casual", "contract", "internship", "graduate"];
export interface Filters {
  where?: StateCode[];
  mode?: WorkMode[];
  type?: EmploymentType[];
}
export function filterCount(filters: Filters): number {
  return (filters.where?.length ?? 0) + (filters.mode?.length ?? 0) + (filters.type?.length ?? 0);
}
export function passesFilters(job: Job, filters: Filters): boolean {
  const where = filters.where ?? [];
  const mode = filters.mode ?? [];
  const type = filters.type ?? [];
  return (
    (!where.length ||
      job.workMode === "remote" ||
      where.some((code) => new RegExp(`\\b(${code}|${STATE_NAMES[code]})\\b`).test(job.location ?? ""))) &&
    (!mode.length || (!!job.workMode && mode.includes(job.workMode))) &&
    (!type.length || (!!job.employmentType && type.includes(job.employmentType)))
  );
}

export interface JobList {
  items: Job[];
  clickedAt: Record<string, string>; // jobId to when it was applied to, on the Applied tab
  nextCursor: string | null;
  loading: boolean;
  error: string;
  loaded: boolean; // a page has arrived
}

// job list before anything arrived (empty + loading)
export const unloadedList: JobList = { items: [], clickedAt: {}, nextCursor: null, loading: true, error: "", loaded: false };

// one page of jobs + counts from API
export type ListPage = Pick<JobList, "items" | "clickedAt" | "nextCursor"> & { counts?: MatchCounts; total?: number };

export async function readPage(t: Tab, auth: string | null, words: string, listFilters: Filters, cursor: string | null): Promise<ListPage> {
  // A visitor's More roles is the public feed, newest first, without the jobs they've applied to; their Applied is
  // kept on their device; Yours needs a profile, so it has nothing to load. A user's tabs are their matches.
  const params = new URLSearchParams();
  if (words) params.set("q", words);
  if (cursor) params.set("cursor", cursor);
  // The filters, as the server reads them (server/jobBoards/feed/listFeed.ts).
  for (const code of listFilters.where ?? []) params.append("state", code);
  for (const mode of listFilters.mode ?? []) params.append("mode", mode);
  for (const type of listFilters.type ?? []) params.append("type", type);
  // A user's every tab answers with all three tabs' counts for the words and filters; the visitor feed with its total.
  if (auth && t === "more") {
    // Every other open job, newest first, unscored.
    const others = await request<{ jobs: Job[]; nextCursor: string | null; counts: MatchCounts }>(`/jobs/more?${params}`, auth);
    return { items: others.jobs, clickedAt: {}, nextCursor: others.nextCursor, counts: others.counts };
  } else if (auth) {
    // Yours: every job scored 30+, topped up to 250, best first; Applied: newest applied first.
    const tabPath = t === "applied" ? "/jobs/applied" : "/jobs/yours";
    const mine = await request<{ matches: Match[]; nextCursor: string | null; counts: MatchCounts }>(`${tabPath}?${params}`, auth);
    const clickedAt = Object.fromEntries(mine.matches.flatMap((m) => (m.appliedAt ? [[m.jobId, m.appliedAt]] : [])));
    return { items: mine.matches, clickedAt, nextCursor: mine.nextCursor, counts: mine.counts };
  } else {
    // Yours and Applied still read the feed, for More roles' count; if that fails, they keep the last one.
    const load = request<{ jobs: Job[]; nextCursor: string | null; total: number }>(`/jobs/more?${params}`);
    const feed = t === "more" ? await load : await load.catch(() => null);
    const clicks = readClicks();
    const applied = new Set(clicks.map(({ job }) => job.jobId));
    const kept = t === "applied" ? clicks.filter(({ job }) => matchesSearch(job, words) && passesFilters(job, listFilters)) : [];
    return {
      items: t === "more" ? feed!.jobs.filter((job) => !applied.has(job.jobId)) : kept.map((c) => c.job),
      clickedAt: Object.fromEntries(kept.map((c) => [c.job.jobId, c.at])),
      nextCursor: t === "more" ? feed!.nextCursor : null,
      total: feed?.total,
    };
  }
}

// The search rule the server uses too: every word typed is in the title or the company.
export function matchesSearch(job: Job, query: string): boolean {
  const text = `${job.title} ${job.company ?? ""}`;
  const words = query
    .slice(0, 300)
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#.&'-]+/u)
    .map((word) => word.replace(/^[.'-]+|[.'-]+$/g, ""))
    .filter(Boolean);
  return [...new Set(words)]
    .slice(0, 8)
    .every((word) => new RegExp(`(^|[^\\p{L}\\p{N}_])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "iu").test(text));
}

// One page after another, without a job that's in both.
export function joinPages(earlier: ListPage | null, next: ListPage): ListPage {
  if (!earlier) return next;
  const known = new Set(earlier.items.map((item) => item.jobId));
  return {
    ...next,
    items: [...earlier.items, ...next.items.filter((item) => !known.has(item.jobId))],
    clickedAt: { ...earlier.clickedAt, ...next.clickedAt },
  };
}

// The tab's list with the job in it: Yours by score then job id (as the server orders it), More roles newest first,
// Applied at the top.
export function withJob(list: JobList, tab: Tab, job: Job, appliedAt?: string): JobList {
  if (!list.loaded) return list;
  const rest = list.items.filter((item) => item.jobId !== job.jobId);
  const goesBefore = (other: Job) => {
    if (tab !== "yours" || !isMatch(job) || !isMatch(other)) return other.postedAt < job.postedAt;
    if (other.matchScore !== job.matchScore) return other.matchScore < job.matchScore;
    return other.jobId < job.jobId;
  };
  const found = rest.findIndex(goesBefore);
  const last = found === -1 ? rest.length : found;
  const at = tab === "applied" ? 0 : last;
  if (at === rest.length && list.nextCursor) return { ...list, items: rest }; // it belongs on a page not loaded yet
  const clickedAt = appliedAt ? { ...list.clickedAt, [job.jobId]: appliedAt } : list.clickedAt;
  return { ...list, items: [...rest.slice(0, at), job, ...rest.slice(at)], clickedAt };
}

// "Opened Acme’s job page": where Apply went, without naming any job site.
export function openedText(job: Job): string {
  const company = job.company?.trim();
  return company ? `Opened ${company}’s job page` : "Opened the job’s page";
}

// The search box. The search runs when they press Enter; emptying the box shows every job again.
export function useSearch(first: string) {
  const [query, setQueryText] = useState(first);
  const [words, setWords] = useState(first); // the words searched for: what's in the box once they press Enter
  const clearSearch = useCallback(() => {
    setQueryText("");
    setWords("");
  }, []);
  const search = useMemo(
    () => ({
      query,
      words,
      setQuery: (text: string) => {
        setQueryText(text);
        if (!text.trim()) setWords("");
      },
      runNow: () => setWords(query.trim()),
      clear: clearSearch,
    }),
    [query, words, clearSearch],
  );
  return { search, clearSearch };
}
