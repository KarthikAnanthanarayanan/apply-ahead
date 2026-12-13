import { waitForBoardSlot } from "./shared/boardTurn.js";
import {
  isRecord,
  records,
  request,
  stringOrNull,
  unexpectedShape,
  validJob,
  webUrlOrNull,
  type AtsJob,
  type FetchDescriptionResult,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { joinAddress, placeJob } from "../location/normalise.js";

const PAGE_SIZE = 1_000;
const API = "https://api.rippling.com/platform/api/ats/v2/board";

// The list has a job once per location: [{ id, name, url, locations: [one] }, { same id, another location }, ...].
export async function fetchJobs(companyBoardId: string, knownIds?: Set<string>): Promise<FetchJobsResult> {
  const items: Record<string, unknown>[] = [];
  for (let page = 0; ; page++) {
    if (page > 0) await waitForBoardSlot("rippling");
    const res = await request(`${API}/${encodeURIComponent(companyBoardId)}/jobs?pageSize=${PAGE_SIZE}&page=${page}`);
    if (!res.ok) return res;
    if (!isRecord(res.body) || !Array.isArray(res.body.items)) return unexpectedShape("{ items: [...] }");
    items.push(...records(res.body.items));
    const totalPages = typeof res.body.totalPages === "number" ? res.body.totalPages : 0;
    if (page + 1 >= totalPages || res.body.items.length === 0) break;
  }

  const byId = new Map<string, { title: string; item: Record<string, unknown>; places: Record<string, unknown>[] }>();
  for (const item of items) {
    const valid = validJob(item.id, item.name);
    if (!valid) continue;
    const entry = byId.get(valid.id) ?? { title: valid.title, item, places: [] };
    entry.places.push(...records(item.locations));
    byId.set(valid.id, entry);
  }

  const jobs = [...byId.entries()].map(
    ([id, { title, item, places }]): AtsJob => ({
      boardJobId: id,
      title,
      ...placeJob({
        locations: places.map((place) => ({
          address: joinAddress(place.city, place.state, place.country),
          text: stringOrNull(place.name),
        })),
      }),
      ...withMetadata("rippling", { locations: places }, title),
      applyUrl: webUrlOrNull(item.url),
      // The list gives no dates: a job is dated when first stored.
      updatedAt: null,
      raw: { ...item, locations: places },
    }),
  );
  // The list has no company name; a job's detail does. Looked up only in discovery, and only for an Australian board.
  const australian = !knownIds && jobs.find((job) => job.country !== null);
  if (!australian) return { ok: true, jobs };
  await waitForBoardSlot("rippling");
  const detail = await fetchDetail(companyBoardId, australian.boardJobId);
  return { ok: true, jobs, companyName: detail.ok ? stringOrNull(detail.job.companyName) : null };
}

// The ad itself; the company's own blurb is left out.
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const detail = await fetchDetail(companyBoardId, id);
  if (!detail.ok) return detail;
  const description = isRecord(detail.job.description) ? detail.job.description.role : detail.job.description;
  return { ok: true, description: stringOrNull(description) };
}

async function fetchDetail(
  companyBoardId: string,
  id: string,
): Promise<{ ok: true; job: Record<string, unknown> } | { ok: false; reason: string; status?: number }> {
  const res = await request(`${API}/${encodeURIComponent(companyBoardId)}/jobs/${encodeURIComponent(id)}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  if (!isRecord(res.body)) return unexpectedShape("{ description: {...} }");
  return { ok: true, job: res.body };
}
