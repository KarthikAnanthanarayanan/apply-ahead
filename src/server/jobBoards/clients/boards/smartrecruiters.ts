import type { FetchedJob, FetchDescriptionResult, FetchJobsResult } from "../common/types.js";
import { isRecord, latestDate, joinSections, records, request, stringOrNull, validIdAndTitle } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { placeJob } from "../../ingest/parse/australianLocation.js";

const PAGE_SIZE = 100;
const API = "https://api.smartrecruiters.com/v1/companies";

export async function fetchJobs(companyBoardId: string, storedJobIds?: Set<string>): Promise<FetchJobsResult> {
  const postings: Record<string, unknown>[] = [];
  let total = 0;
  for (let page = 0; ; page++) {
    if (page > 0) await waitForBoardSlot(paceKey("smartrecruiters", companyBoardId));
    const res = await request(
      `${API}/${encodeURIComponent(companyBoardId)}/postings?country=au&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
    );
    if (!res.ok) return res;
    if (!isRecord(res.body) || !Array.isArray(res.body.content))
      return { ok: false, reason: "unexpected response shape: expected { content: [...] }" };
    postings.push(...records(res.body.content));
    total = typeof res.body.totalFound === "number" ? res.body.totalFound : 0;
    // Early break for discovery
    if (!storedJobIds || res.body.content.length < PAGE_SIZE || postings.length >= total) break;
  }

  let boardName: string | null = null;
  const jobs = postings.flatMap((posting): FetchedJob[] => {
    const valid = validIdAndTitle(posting.id, posting.name, posting.visibility !== undefined && posting.visibility !== "PUBLIC");
    if (!valid) return [];
    const company = isRecord(posting.company) ? posting.company : {};
    boardName ??= stringOrNull(company.name);
    const place = isRecord(posting.location) ? posting.location : {};
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob([
          {
            text: stringOrNull(place.fullLocation),
            country: stringOrNull(place.country),
            state: stringOrNull(place.region),
            city: stringOrNull(place.city),
          },
        ]),
        ...withMetadata("smartrecruiters", posting),
        applyUrl: `https://jobs.smartrecruiters.com/${encodeURIComponent(stringOrNull(company.identifier) ?? companyBoardId)}/${encodeURIComponent(valid.id)}`,
        updatedAt: latestDate(posting.releasedDate),
        raw: posting,
      },
    ];
  });
  return { ok: true, jobs, companyName: boardName, ...(postings.length < total && { partial: true }) };
}

// The list has no descriptions; a posting's detail has the ad in sections. The company's own blurb is left out.
const SECTIONS = ["jobDescription", "qualifications", "additionalInformation"];

export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const res = await request(`${API}/${encodeURIComponent(companyBoardId)}/postings/${encodeURIComponent(id)}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  if (!isRecord(res.body)) return { ok: false, reason: "unexpected response shape: expected { jobAd: {...} }" };
  const sections = isRecord(res.body.jobAd) && isRecord(res.body.jobAd.sections) ? res.body.jobAd.sections : {};
  const parts = SECTIONS.map((key): [unknown, unknown] => {
    const section = isRecord(sections[key]) ? sections[key] : {};
    return [section.title, section.text];
  });
  return { ok: true, description: joinSections(parts) };
}
