import { waitForBoardSlot } from "./shared/boardTurn.js";
import {
  isRecord,
  jobDate,
  records,
  request,
  stringOrNull,
  unexpectedShape,
  validJob,
  type AtsJob,
  type FetchJobsResult,
} from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { joinAddress, placeJob } from "../location/normalise.js";

export async function fetchJobs(companyBoardId: string, knownIds?: Set<string>): Promise<FetchJobsResult> {
  const res = await request(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(companyBoardId)}`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobs)) return unexpectedShape("{ jobs: [...] }");

  const jobs = records(res.body.jobs).flatMap((job): AtsJob[] => {
    // isListed is false for privately listed jobs (internal hires etc.).
    const valid = validJob(job.id, job.title, job.isListed === false);
    if (!valid) return [];
    // The primary location, then the secondary ones: each { location, address: { postalAddress } }.
    const locations = [job, ...records(job.secondaryLocations)].map((entry) => {
      const address = isRecord(entry.address) && isRecord(entry.address.postalAddress) ? entry.address.postalAddress : {};
      return {
        address: joinAddress(address.addressLocality, address.addressRegion, address.addressCountry),
        text: stringOrNull(entry.location),
      };
    });
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob({ locations }),
        // isRemote is also true for hybrid jobs, so use workplaceType.
        ...withMetadata("ashby", job, valid.title),
        applyUrl: stringOrNull(job.jobUrl),
        // Ashby gives only publishedAt, the posting date.
        updatedAt: jobDate(null, job.publishedAt),
        raw: job,
      },
    ];
  });
  // The posting API has no organisation name; the hosted board's GraphQL API names it.
  if (knownIds || !jobs.some((job) => job.country !== null)) return { ok: true, jobs }; // discovery only, of an Australian board
  await waitForBoardSlot("ashby");
  const org = await request("https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiOrganizationFromHostedJobsPageName", {
    once: true,
    post: {
      operationName: "ApiOrganizationFromHostedJobsPageName",
      variables: { organizationHostedJobsPageName: companyBoardId, searchContext: "JobBoard" },
      query:
        "query ApiOrganizationFromHostedJobsPageName($organizationHostedJobsPageName: String!, $searchContext: OrganizationSearchContext) { organization: organizationFromHostedJobsPageName(organizationHostedJobsPageName: $organizationHostedJobsPageName, searchContext: $searchContext) { name } }",
    },
  });
  const data = org.ok && isRecord(org.body) && isRecord(org.body.data) ? org.body.data : {};
  return { ok: true, jobs, companyName: isRecord(data.organization) ? stringOrNull(data.organization.name) : null };
}
