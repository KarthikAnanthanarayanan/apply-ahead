import type { FetchedJob, FetchJobsResult } from "../common/types.js";
import { isRecord, latestDate, records, request, stringOrNull, validIdAndTitle } from "../common/http.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { placeJob } from "../../ingest/parse/australianLocation.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await request(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(companyBoardId)}/jobs?content=true`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobs))
    return { ok: false, reason: "unexpected response shape: expected { jobs: [...] }" };

  const jobs = records(res.body.jobs).flatMap((job): FetchedJob[] => {
    const valid = validIdAndTitle(job.id, job.title);
    if (!valid) return [];
    const location = isRecord(job.location) ? stringOrNull(job.location.name) : null;
    const namesNoPlace = /^(hybrid|in-office|distributed|[\s;])+$/i.test(location ?? "");
    const offices = records(job.offices).map((office) => ({ text: stringOrNull(office.location) ?? stringOrNull(office.name) }));
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        // An office's address and its name as a fallback: { name: "Remote Australia" } has no address.
        ...placeJob(namesNoPlace ? offices : [{ text: location }]),
        // How workmode is worked out for greenhouse: Greenhouse has no remote field AND is in the only the location's text: "Remote - Australia".
        ...withMetadata("greenhouse", job),
        applyUrl: stringOrNull(job.absolute_url),
        // updated_at moves when the job is edited or reposted and first_published is the original posting date.
        updatedAt: latestDate(job.updated_at, job.first_published),
        raw: job,
      },
    ];
  });
  // Each job gives the board's company name: { company_name: "Bellroy" }.
  const companyName = records(res.body.jobs)
    .map((job) => stringOrNull(job.company_name))
    .find(Boolean);
  return { ok: true, jobs, companyName };
}
