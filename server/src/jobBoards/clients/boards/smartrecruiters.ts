import type { AtsJob, FetchDescriptionResult, FetchJobsResult } from "../common/types.js";
import { isRecord, jobDate, records, request, stringOrNull, unexpectedShape, validJob } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { withMetadata } from "../../ingest/parse/metadata.js";
import { joinAddress, placeJob } from "../../ingest/parse/location.js";

const PAGE_SIZE = 100;
const API = "https://api.smartrecruiters.com/v1/companies";

export async function fetchJobs(companyBoardId: string, knownIds?: Set<string>): Promise<FetchJobsResult> {
  const postings: Record<string, unknown>[] = [];
  for (let page = 0; ; page++) {
    if (page > 0) await waitForBoardSlot(paceKey("smartrecruiters", companyBoardId));
    const res = await request(
      `${API}/${encodeURIComponent(companyBoardId)}/postings?country=au&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
    );
    if (!res.ok) return res;
    if (!isRecord(res.body) || !Array.isArray(res.body.content)) return unexpectedShape("{ content: [...] }");
    postings.push(...records(res.body.content));
    const total = typeof res.body.totalFound === "number" ? res.body.totalFound : 0;
    // Early break for discovery
    if (!knownIds || res.body.content.length < PAGE_SIZE || postings.length >= total) break;
  }

  let boardName: string | null = null;
  const jobs = postings.flatMap((posting): AtsJob[] => {
    const valid = validJob(posting.id, posting.name, posting.visibility !== undefined && posting.visibility !== "PUBLIC");
    if (!valid) return [];
    const company = isRecord(posting.company) ? posting.company : {};
    boardName ??= stringOrNull(company.name);
    const place = isRecord(posting.location) ? posting.location : {};
    const country = stringOrNull(place.country)?.toUpperCase();
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob({ locations: [{ address: joinAddress(place.city, place.region, country), text: stringOrNull(place.fullLocation) }] }),
        ...withMetadata("smartrecruiters", posting, valid.title),
        applyUrl: `https://jobs.smartrecruiters.com/${encodeURIComponent(stringOrNull(company.identifier) ?? companyBoardId)}/${encodeURIComponent(valid.id)}`,
        updatedAt: jobDate(posting.releasedDate),
        raw: posting,
      },
    ];
  });
  return { ok: true, jobs, companyName: boardName };
}

// The list has no descriptions; a posting's detail has the ad in sections. The company's own blurb is left out.
const SECTIONS = ["jobDescription", "qualifications", "additionalInformation"];

export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const res = await request(`${API}/${encodeURIComponent(companyBoardId)}/postings/${encodeURIComponent(id)}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  if (!isRecord(res.body)) return unexpectedShape("{ jobAd: {...} }");
  const sections = isRecord(res.body.jobAd) && isRecord(res.body.jobAd.sections) ? res.body.jobAd.sections : {};
  const description = SECTIONS.flatMap((key) => {
    const section = sections[key];
    if (!isRecord(section)) return [];
    const text = stringOrNull(section.text);
    if (!text) return [];
    const title = stringOrNull(section.title);
    return [title ? `<h3>${title}</h3>${text}` : text];
  }).join("\n");
  return { ok: true, description: description || null };
}
