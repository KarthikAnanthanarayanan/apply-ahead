import { load } from "cheerio/slim";
import type { FetchedJob, FetchDescriptionResult, FetchJobsResult } from "../common/types.js";
import { isRecord, joinSections, records, request, stringOrNull, validIdAndTitle } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { placeJob } from "../../ingest/parse/australianLocation.js";

const PAGE_SIZE = 100;
const BOARD_ID = /^([a-z0-9-]+(?:\.[a-z0-9-]+){1,3})\/([A-Za-z0-9_]+)$/i;

export async function fetchJobs(companyBoardId: string, storedJobIds?: Set<string>): Promise<FetchJobsResult> {
  const [, pod, site] = BOARD_ID.exec(companyBoardId) ?? [];
  if (!pod || !site) return { ok: false, reason: `invalid board id "${companyBoardId}", expected "pod/site"` }; // pod = company's server | site = which careers site
  const jobs: FetchedJob[] = [];
  const seen = new Set<string>();
  for (let page = 0; ; page++) {
    // location=Australia keeps only Australian jobs, secondary locations included (the location facets list only the biggest places)
    const finder = `findReqs;siteNumber=${site},location=Australia,limit=${PAGE_SIZE},offset=${page * PAGE_SIZE},sortBy=POSTING_DATES_DESC`;
    const url = `${apiBaseUrl(pod)}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=${finder}`;
    if (page > 0) await waitForBoardSlot(paceKey("oracle", companyBoardId));
    const res = await request(url);

    if (!res.ok) return res;

    const search = records(isRecord(res.body) ? res.body.items : null)[0];
    if (!search || typeof search.TotalJobsCount !== "number" || !Array.isArray(search.requisitionList))
      return { ok: false, reason: "Oracle's job list has changed shape" };
    const requisitions = records(search.requisitionList);
    for (const requisition of requisitions) {
      const job = requisitionToJob(requisition, pod, site);
      if (job && !seen.has(job.boardJobId)) {
        seen.add(job.boardJobId);
        jobs.push(job);
      }
    }

    const companyName = !storedJobIds && jobs.length > 0 ? await fetchCompanyName(pod, site) : null;
    if (requisitions.length === 0 || (page + 1) * PAGE_SIZE >= search.TotalJobsCount) return { ok: true, jobs, companyName };
    if (!storedJobIds && jobs.some((job) => job.country !== null)) return { ok: true, jobs, companyName }; // discovery needs only one Australian job
  }
}

// different request destination to return html and read companyName from og tag
async function fetchCompanyName(pod: string, site: string): Promise<string | null> {
  const res = await request(`https://${pod.toLowerCase()}.oraclecloud.com/hcmUI/CandidateExperience/en/sites/${site}`);
  if (!res.ok || typeof res.body !== "string") return null;
  const siteName = load(res.body)('meta[property="og:site_name"]').attr("content") ?? "";
  return siteName.replace(/(^|\s+)(external |internal )?(careers?|jobs?)\b.*$/i, "").trim() || null;
}

export function requisitionToJob(requisition: Record<string, unknown>, pod: string, site: string): FetchedJob | null {
  const valid = validIdAndTitle(requisition.Id, requisition.Title);
  if (!valid || !/^\d+$/.test(valid.id)) return null;
  const secondary = records(requisition.secondaryLocations).flatMap((place) => stringOrNull(place.Name) ?? []);
  const boardData = {
    id: valid.id,
    title: valid.title,
    posted_date: stringOrNull(requisition.PostedDate),
    location: stringOrNull(requisition.PrimaryLocation),
    country: stringOrNull(requisition.PrimaryLocationCountry),
    secondary_locations: secondary,
    workplace_type: stringOrNull(requisition.WorkplaceType),
    job_schedule: stringOrNull(requisition.JobSchedule),
  };
  return {
    boardJobId: valid.id,
    title: valid.title,
    ...placeJob([
      { text: boardData.location, country: boardData.country },
      ...records(requisition.secondaryLocations).map((place) => ({
        text: stringOrNull(place.Name),
        country: stringOrNull(place.CountryCode),
      })),
    ]),
    ...withMetadata("oracle", boardData),
    applyUrl: `https://${pod.toLowerCase()}.oraclecloud.com/hcmUI/CandidateExperience/en/sites/${site}/job/${valid.id}`,
    updatedAt: boardData.posted_date ? `${boardData.posted_date}T00:00:00.000Z` : null,
    raw: boardData,
  };
}

// Nested fetch
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const [, pod, site] = BOARD_ID.exec(companyBoardId) ?? [];
  if (!pod || !site || !/^\d+$/.test(id)) return { ok: false, reason: "not an Oracle Recruiting job" };
  const url = `${apiBaseUrl(pod)}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${id}%22,siteNumber=${site}`;
  const res = await request(url);
  if (!res.ok) return res;
  const detail = isRecord(res.body) ? records(res.body.items)[0] : undefined;
  if (!detail) return { ok: false, reason: "job not found", status: 404 };
  return {
    ok: true,
    description: joinSections([
      [null, detail.ExternalDescriptionStr],
      ["Responsibilities", detail.ExternalResponsibilitiesStr],
      ["Qualifications", detail.ExternalQualificationsStr],
    ]),
  };
}

function apiBaseUrl(pod: string): string {
  return `https://${pod.toLowerCase()}.oraclecloud.com/hcmRestApi/resources/latest`;
}
