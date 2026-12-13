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

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await request(`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(companyBoardId)}?details=true`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobs)) return unexpectedShape("{ jobs: [...] }");

  // A job in several places is listed once per place, each entry with that place's city and country: each entry is its own job.
  const jobs = records(res.body.jobs).flatMap((job): AtsJob[] => {
    const valid = validJob(job.shortcode, job.title);
    if (!valid) return [];
    return [
      {
        boardJobId: `${valid.id}/${stringOrNull(job.city) ?? ""}`,
        title: valid.title,
        ...placeJob({ locations: [{ address: joinAddress(job.city, job.state, job.country) }] }),
        ...withMetadata("workable", job, valid.title),
        applyUrl: stringOrNull(job.url),
        // Workable gives posting dates only.
        updatedAt: jobDate(job.published_on, job.created_at),
        raw: job,
      },
    ];
  });
  // The account's name is in the same response: { name: "Acme", jobs: [...] }.
  return { ok: true, jobs, companyName: stringOrNull(res.body.name) };
}
