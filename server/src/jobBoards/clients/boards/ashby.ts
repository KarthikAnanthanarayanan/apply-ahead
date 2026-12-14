import type { FetchedJob, FetchJobsResult } from "../common/types.js";
import { isRecord, latestDate, records, request, stringOrNull, validIdAndTitle } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { joinAddress, placeJob } from "../../ingest/parse/australianLocation.js";

export async function fetchJobs(companyBoardId: string, storedJobIds?: Set<string>): Promise<FetchJobsResult> {
  const res = await request(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(companyBoardId)}`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobs))
    return { ok: false, reason: "unexpected response shape: expected { jobs: [...] }" };

  const jobs = records(res.body.jobs).flatMap((job): FetchedJob[] => {
    const valid = validIdAndTitle(job.id, job.title, job.isListed === false); // negate isListed to see if its private job or nah
    if (!valid) return [];
    // primary location AND secondary location by itself
    //   { address: "Sydney, NSW, Australia", text: "Sydney" },       // primary (from the job itself)
    //   { address: "Melbourne, VIC, Australia", text: "Melbourne" }  // secondary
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
        ...withMetadata("ashby", job, valid.title),
        applyUrl: stringOrNull(job.jobUrl),
        // Ashby gives only publishedAt, the posting date.
        updatedAt: latestDate(job.publishedAt),
        raw: job,
      },
    ];
  });
  // If company is already svaed (post-discovery), then return as we can backfill in injestJobs
  if (storedJobIds || !jobs.some((job) => job.country !== null)) return { ok: true, jobs }; // discovery only, of an Australian board

  // If not, we need to look it up using a GRAPHQL approach
  await waitForBoardSlot(paceKey("ashby", companyBoardId));
  const org = await request("https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiOrganizationFromHostedJobsPageName", {
    operationName: "ApiOrganizationFromHostedJobsPageName",
    variables: { organizationHostedJobsPageName: companyBoardId, searchContext: "JobBoard" },
    query:
      "query ApiOrganizationFromHostedJobsPageName($organizationHostedJobsPageName: String!, $searchContext: OrganizationSearchContext) { organization: organizationFromHostedJobsPageName(organizationHostedJobsPageName: $organizationHostedJobsPageName, searchContext: $searchContext) { name } }",
  });
  const graphqlData = org.ok && isRecord(org.body) && isRecord(org.body.data) ? org.body.data : {};
  return { ok: true, jobs, companyName: isRecord(graphqlData.organization) ? stringOrNull(graphqlData.organization.name) : null };
}
