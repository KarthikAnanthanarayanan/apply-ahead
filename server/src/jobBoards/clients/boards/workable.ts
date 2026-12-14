import type { FetchedJob, FetchJobsResult } from "../common/types.js";
import { isRecord, latestDate, records, request, stringOrNull, validIdAndTitle } from "../common/http.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { placeJob } from "../../ingest/parse/australianLocation.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await request(`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(companyBoardId)}?details=true`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobs))
    return { ok: false, reason: "unexpected response shape: expected { jobs: [...] }" };

  // A job in several places is listed once per place, each entry with that place's city and country: each entry is its own job.
  const jobs = records(res.body.jobs).flatMap((job): FetchedJob[] => {
    const valid = validIdAndTitle(job.shortcode, job.title);
    if (!valid) return [];
    return [
      {
        boardJobId: `${valid.id}/${stringOrNull(job.city) ?? ""}`,
        title: valid.title,
        ...placeJob([{ country: stringOrNull(job.country), state: stringOrNull(job.state), city: stringOrNull(job.city) }]),
        ...withMetadata("workable", job, valid.title),
        applyUrl: stringOrNull(job.url),
        // Workable gives posting dates only.
        updatedAt: latestDate(job.published_on, job.created_at),
        raw: job,
      },
    ];
  });
  return { ok: true, jobs, companyName: stringOrNull(res.body.name) };
}
