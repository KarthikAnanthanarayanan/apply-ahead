import type { FetchedJob, FetchDescriptionResult, FetchJobsResult } from "../common/types.js";
import { isRecord, records, request, stringOrNull, validIdAndTitle } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { joinAddress, placeJob } from "../../ingest/parse/australianLocation.js";

const careersUrl = (companyBoardId: string) => `https://${encodeURIComponent(companyBoardId)}.bamboohr.com/careers`;

export async function fetchJobs(companyBoardId: string, storedJobIds?: Set<string>): Promise<FetchJobsResult> {
  const careersPage = careersUrl(companyBoardId);
  const res = await request(`${careersPage}/list`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.result))
    return { ok: false, reason: "unexpected response shape: expected { result: [...] }" };

  const jobs: FetchedJob[] = [];
  for (const job of records(res.body.result)) {
    if (!storedJobIds && jobs.some((listed) => listed.country !== null)) break; // discovery needs only one Australian job
    const valid = validIdAndTitle(job.id, job.jobOpeningName);
    if (!valid) continue;
    // A stored job needs no detail request: it's Australian, its list town places it, and ingest keeps its description.
    let opening: Record<string, unknown> = { location: { ...(isRecord(job.location) ? job.location : {}), addressCountry: "Australia" } };
    if (!storedJobIds?.has(valid.id)) {
      // A job the list places in another country is never kept: { atsLocation: { country: "United Kingdom" } }.
      const country = isRecord(job.atsLocation) ? stringOrNull(job.atsLocation.country) : null;
      if (country && country !== "Australia") continue;
      await waitForBoardSlot(paceKey("bamboohr", companyBoardId));
      const detail = await request(`${careersPage}/${encodeURIComponent(valid.id)}/detail`);
      if (!detail.ok && detail.status === 404) continue; // closed since the list was read
      if (!detail.ok) return detail;
      const found = isRecord(detail.body) && isRecord(detail.body.result) ? detail.body.result.jobOpening : null;
      if (!isRecord(found)) return { ok: false, reason: "unexpected response shape: expected { result: { jobOpening: {...} } }" };
      opening = found;
    }
    const place = isRecord(opening.location) ? opening.location : {};
    const boardData = { ...job, description: opening.description };
    jobs.push({
      boardJobId: valid.id,
      title: valid.title,
      ...placeJob({ locations: [{ address: joinAddress(place.city, place.state, place.postalCode, place.addressCountry) }] }),
      ...withMetadata("bamboohr", boardData, valid.title),
      applyUrl: `${careersPage}/${encodeURIComponent(valid.id)}`,
      // BambooHR's list gives no dates.
      updatedAt: null,
      raw: boardData,
    });
  }
  // The careers company info names the company: { result: { name: "Hapana" } }.
  if (storedJobIds || !jobs.some((job) => job.country !== null)) return { ok: true, jobs }; // discovery only, of an Australian board
  await waitForBoardSlot(paceKey("bamboohr", companyBoardId));
  const companyInfo = await request(`${careersPage}/company-info`);
  const companyName =
    companyInfo.ok && isRecord(companyInfo.body) && isRecord(companyInfo.body.result) ? stringOrNull(companyInfo.body.result.name) : null;
  return { ok: true, jobs, companyName };
}

// Nested description for each job's is in its detail.
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const res = await request(`${careersUrl(companyBoardId)}/${encodeURIComponent(id)}/detail`);
  if (!res.ok) return res;
  const opening = isRecord(res.body) && isRecord(res.body.result) ? res.body.result.jobOpening : null;
  if (!isRecord(opening)) return { ok: false, reason: "unexpected response shape: expected { result: { jobOpening: {...} } }" };
  return { ok: true, description: stringOrNull(opening.description) };
}
