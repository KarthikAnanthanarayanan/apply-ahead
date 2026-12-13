import type { AtsJob, FetchDescriptionResult, FetchJobsResult } from "../common/types.js";
import { isRecord, records, request, stringOrNull, validJob } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { withMetadata } from "../../ingest/parse/metadata.js";
import { placeJob } from "../../ingest/parse/location.js";

const PAGE_SIZE = 100;
const BOARD_ID = /^([a-z0-9-]+(?:\.[a-z0-9-]+){1,3})\/([A-Za-z0-9_]+)$/i;

function api(pod: string): string {
  return `https://${pod.toLowerCase()}.oraclecloud.com/hcmRestApi/resources/latest`;
}

export async function fetchJobs(companyBoardId: string, knownIds?: Set<string>): Promise<FetchJobsResult> {
  const [, pod, site] = BOARD_ID.exec(companyBoardId) ?? [];
  if (!pod || !site) return { ok: false, reason: `invalid board id "${companyBoardId}", expected "pod/site"` }; // pod = company's server | site = which careers site
  const jobs: AtsJob[] = [];
  const seen = new Set<string>();
  for (let page = 0; ; page++) {
    // location=Australia keeps only Australian jobs, secondary locations included (the location facets list only the biggest places)
    const finder = `findReqs;siteNumber=${site},location=Australia,limit=${PAGE_SIZE},offset=${page * PAGE_SIZE},sortBy=POSTING_DATES_DESC`;
    const url = `${api(pod)}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=${finder}`;
    if (page > 0) await waitForBoardSlot(paceKey("oracle", companyBoardId));
    const res = await request(url);

    if (!res.ok) return res;

    const search = records(isRecord(res.body) ? res.body.items : null)[0];
    if (!search || typeof search.TotalJobsCount !== "number" || !Array.isArray(search.requisitionList))
      return { ok: false, reason: "Oracle's job list has changed shape" };
    const listed = records(search.requisitionList);
    for (const posting of listed) {
      const job = toJob(posting, pod, site);
      if (job && !seen.has(job.boardJobId)) {
        seen.add(job.boardJobId);
        jobs.push(job);
      }
    }
    if (listed.length < PAGE_SIZE || (page + 1) * PAGE_SIZE >= search.TotalJobsCount) return { ok: true, jobs };
    if (!knownIds && jobs.some((job) => job.country !== null)) return { ok: true, jobs }; // discovery needs only one Australian job
  }
}

export function toJob(requisition: Record<string, unknown>, pod: string, site: string): AtsJob | null {
  const valid = validJob(requisition.Id, requisition.Title);
  if (!valid || !/^\d+$/.test(valid.id)) return null;
  const secondary = records(requisition.secondaryLocations).flatMap((place) => stringOrNull(place.Name) ?? []);
  const raw = {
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
    ...placeJob({ locations: [raw.location, ...secondary].map((text) => ({ text })) }),
    ...withMetadata("oracle", raw, valid.title),
    applyUrl: `https://${pod.toLowerCase()}.oraclecloud.com/hcmUI/CandidateExperience/en/sites/${site}/job/${valid.id}`,
    updatedAt: raw.posted_date ? `${raw.posted_date}T00:00:00.000Z` : null,
    raw,
  };
}

// Nested fetch
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const [, pod, site] = BOARD_ID.exec(companyBoardId) ?? [];
  if (!pod || !site || !/^\d+$/.test(id)) return { ok: false, reason: "not an Oracle Recruiting job" };
  const url = `${api(pod)}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${id}%22,siteNumber=${site}`;
  const res = await request(url);
  if (!res.ok) return res;
  const detail = isRecord(res.body) ? records(res.body.items)[0] : undefined;
  if (!detail) return { ok: false, reason: "job not found", status: 404 };
  const parts = (
    [
      [null, detail.ExternalDescriptionStr],
      ["Responsibilities", detail.ExternalResponsibilitiesStr],
      ["Qualifications", detail.ExternalQualificationsStr],
    ] as const
  ).flatMap(([heading, value]) => {
    const text = stringOrNull(value);
    return text === null ? [] : [heading ? `<h3>${heading}</h3>${text}` : text];
  });
  return { ok: true, description: parts.join("\n") || null };
}
