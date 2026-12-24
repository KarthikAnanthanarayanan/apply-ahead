import type { FetchedJob, FetchDescriptionResult, FetchJobsResult } from "../common/types.js";
import { isRecord, records, request, stringOrNull, validIdAndTitle } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { placeJob } from "../../ingest/parse/australianLocation.js";

const PAGE_SIZE = 1_000; // jobs per page
const API = "https://api.rippling.com/platform/api/ats/v2/board";

export async function fetchJobs(companyBoardId: string, storedJobIds?: Set<string>): Promise<FetchJobsResult> {
  const listedJobs: Record<string, unknown>[] = [];
  let partial = false;
  for (let page = 0; ; page++) {
    if (page > 0) await waitForBoardSlot(paceKey("rippling", companyBoardId));
    const res = await request(`${API}/${encodeURIComponent(companyBoardId)}/jobs?pageSize=${PAGE_SIZE}&page=${page}`);
    if (!res.ok) return res;
    if (!isRecord(res.body) || !Array.isArray(res.body.items))
      return { ok: false, reason: "unexpected response shape: expected { items: [...] }" };
    listedJobs.push(...records(res.body.items));
    const totalPages = typeof res.body.totalPages === "number" ? res.body.totalPages : 0;
    partial = page + 1 < totalPages;
    if (page + 1 >= totalPages || res.body.items.length === 0) break;
  }

  const jobs = listedJobs.flatMap((item): FetchedJob[] => {
    const valid = validIdAndTitle(item.id, item.name);
    if (!valid) return [];
    const places = records(item.locations);
    return [
      {
        boardJobId: `${valid.id}/${stringOrNull(places[0]?.city) ?? ""}`,
        title: valid.title,
        ...placeJob(
          places.map((place) => ({
            text: stringOrNull(place.name),
            country: stringOrNull(place.country),
            state: stringOrNull(place.state),
            city: stringOrNull(place.city),
          })),
        ),
        ...withMetadata("rippling", { locations: places }),
        applyUrl: stringOrNull(item.url),
        updatedAt: null,
        raw: item,
      },
    ];
  });
  // The list has no company name and only a job's detail does.
  const australianJob = !storedJobIds && jobs.find((job) => job.country !== null);
  if (!australianJob) return { ok: true, jobs, partial }; // early exit for discovery
  await waitForBoardSlot(paceKey("rippling", companyBoardId));
  const res = await request(
    `${API}/${encodeURIComponent(companyBoardId)}/jobs/${encodeURIComponent(australianJob.boardJobId.split("/")[0])}`,
  );
  return { ok: true, jobs, companyName: res.ok && isRecord(res.body) ? stringOrNull(res.body.companyName) : null };
}

// The ad itsel and the the company's own blurb is left out.
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const res = await request(`${API}/${encodeURIComponent(companyBoardId)}/jobs/${encodeURIComponent(id.split("/")[0])}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  if (!isRecord(res.body)) return { ok: false, reason: "unexpected response shape: expected { description: {...} }" };
  return { ok: true, description: stringOrNull(isRecord(res.body.description) ? res.body.description.role : res.body.description) };
}
