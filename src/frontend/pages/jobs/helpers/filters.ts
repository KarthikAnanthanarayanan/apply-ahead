import { useCallback, useMemo, useState } from "react";
import { request } from "../../../api/client";
import { isMatch, type EmploymentType, type Job, type MatchCounts, type Tab, type WorkMode } from "../../../api/jobs";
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
  // build params
  const params = new URLSearchParams();
  if (words) params.set("q", words);
  if (cursor) params.set("cursor", cursor);
  for (const code of listFilters.where ?? []) params.append("state", code);
  for (const mode of listFilters.mode ?? []) params.append("mode", mode);
  for (const type of listFilters.type ?? []) params.append("type", type);

  // more API req
  if (auth && t === "more") {
    const others = await request<{ jobs: Job[]; nextCursor: string | null; counts: MatchCounts }>(`/jobs/more?${params}`, auth);
    return { items: others.jobs, clickedAt: {}, nextCursor: others.nextCursor, counts: others.counts };
  } else if (auth) {
    // Applied | Yours API req
    const tabPath = t === "applied" ? "/jobs/applied" : "/jobs/yours";
    const mine = await request<{ matches: Job[]; nextCursor: string | null; counts: MatchCounts }>(`${tabPath}?${params}`, auth);
    const clickedAt = Object.fromEntries(mine.matches.flatMap((m) => (m.appliedAt ? [[m.jobId, m.appliedAt]] : [])));
    return { items: mine.matches, clickedAt, nextCursor: mine.nextCursor, counts: mine.counts };
  } else {
    // Visitor more API req (API request for more | mock API for apply due to visitor)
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
  const place = job.location === "Remote (Australia)" ? "" : (job.location ?? "");
  const state = (code: string) => STATE_NAMES[code.toUpperCase() as StateCode] as string | undefined;
  const text = `${job.title} ${job.company ?? ""} ${place.replace(/\b[A-Z]{2,3}$/, (code) => state(code) ?? code)}`;
  const words = query
    .slice(0, 300)
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#.&'-]+/u)
    .map((word) => word.replace(/^[.'-]+|[.'-]+$/g, ""))
    .filter(Boolean);
  return [...new Set(words)]
    .slice(0, 8)
    .every((word) =>
      new RegExp(
        `(^|[^\\p{L}\\p{N}_])${word === "intern" ? "intern(s|[^\\p{L}\\p{N}_]|$)" : word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` +
          (state(word) ? `|(^|[^\\p{L}\\p{N}_])${state(word)}` : ""),
        "iu",
      ).test(text),
    );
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

// Add job to that list
export function withJob(list: JobList, tab: Tab, job: Job, appliedAt?: string): JobList {
  if (!list.loaded) return list;
  const rest = list.items.filter((item) => item.jobId !== job.jobId);

  const goesBefore = (other: Job) => {
    if (tab !== "yours" || !isMatch(job) || !isMatch(other)) return other.postedAt < job.postedAt; // applied feed
    if (other.matchScore !== job.matchScore) return other.matchScore < job.matchScore; // yours feed by score
    return other.jobId < job.jobId; // yours feed by id
  };

  const at = tab === "applied" ? 0 : rest.findIndex(goesBefore); // get index and applied is 0 as order by applied first
  if (at === -1 && list.nextCursor) return { ...list, items: rest }; // belongs further down, in jobs not loaded yet
  rest.splice(at === -1 ? rest.length : at, 0, job); // put it in its spot, or last
  return { ...list, items: rest, clickedAt: appliedAt ? { ...list.clickedAt, [job.jobId]: appliedAt } : list.clickedAt };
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
