import type { AtsJob, FetchDescriptionResult, FetchJobsResult } from "../common/types.js";
import { isRecord, records, request, stringOrNull, validJob } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { joinAddress, placeJob } from "../../ingest/parse/australianLocation.js";

const PAGE_SIZE = 1_000; // jobs per page
const API = "https://api.rippling.com/platform/api/ats/v2/board";

export async function fetchJobs(companyBoardId: string, knownIds?: Set<string>): Promise<FetchJobsResult> {
  const items: Record<string, unknown>[] = [];
  for (let page = 0; ; page++) {
    if (page > 0) await waitForBoardSlot(paceKey("rippling", companyBoardId));
    const res = await request(`${API}/${encodeURIComponent(companyBoardId)}/jobs?pageSize=${PAGE_SIZE}&page=${page}`);
    if (!res.ok) return res;
    if (!isRecord(res.body) || !Array.isArray(res.body.items))
      return { ok: false, reason: "unexpected response shape: expected { items: [...] }" };
    items.push(...records(res.body.items));
    const totalPages = typeof res.body.totalPages === "number" ? res.body.totalPages : 0;
    if (page + 1 >= totalPages || res.body.items.length === 0) break;
  }

  const jobs = items.flatMap((item): AtsJob[] => {
    const valid = validJob(item.id, item.name);
    if (!valid) return [];
    const places = records(item.locations);
    return [
      {
        boardJobId: `${valid.id}/${stringOrNull(places[0]?.city) ?? ""}`,
        title: valid.title,
        ...placeJob({
          locations: places.map((place) => ({
            address: joinAddress(place.city, place.state, place.country),
            text: stringOrNull(place.name),
          })),
        }),
        ...withMetadata("rippling", { locations: places }, valid.title),
        applyUrl: stringOrNull(item.url),
        updatedAt: null,
        raw: item,
      },
    ];
  });
  // The list has no company name and only a job's detail does.
  const australian = !knownIds && jobs.find((job) => job.country !== null);
  if (!australian) return { ok: true, jobs }; // early exit for discovery
  await waitForBoardSlot(paceKey("rippling", companyBoardId));
  const res = await request(`${API}/${encodeURIComponent(companyBoardId)}/jobs/${encodeURIComponent(australian.boardJobId.split("/")[0])}`);
  return { ok: true, jobs, companyName: res.ok && isRecord(res.body) ? stringOrNull(res.body.companyName) : null };
}

// The ad itsel and the the company's own blurb is left out.
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const res = await request(`${API}/${encodeURIComponent(companyBoardId)}/jobs/${encodeURIComponent(id.split("/")[0])}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  if (!isRecord(res.body)) return { ok: false, reason: "unexpected response shape: expected { description: {...} }" };
  return { ok: true, description: stringOrNull(isRecord(res.body.description) ? res.body.description.role : res.body.description) };
}
