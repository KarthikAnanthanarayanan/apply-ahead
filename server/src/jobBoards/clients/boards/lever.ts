import type { FetchedJob, FetchJobsResult } from "../common/types.js";
import { isRecord, latestDate, records, request, stringOrNull, validIdAndTitle } from "../common/http.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { joinAddress, placeJob } from "../../ingest/parse/australianLocation.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  // Handle eu and normal lever lookups
  const eu = companyBoardId.startsWith("eu/");
  const [api, slug] = eu ? ["api.eu.lever.co", companyBoardId.slice(3)] : ["api.lever.co", companyBoardId]; // slice 3 drops first few eu chars like: "eu/canva".slice(3) → "canva"
  // The whole list in one request: Jobgether's is 42MB, so Lever gets a longer timeout than other boards.
  const res = await request(`https://${api}/v0/postings/${encodeURIComponent(slug)}?mode=json`);
  if (!res.ok) return res;
  if (!Array.isArray(res.body)) return { ok: false, reason: "unexpected response shape: expected an array of postings" };

  const jobs = records(res.body).flatMap((job): FetchedJob[] => {
    const valid = validIdAndTitle(job.id, job.text);
    if (!valid) return [];
    const categories = isRecord(job.categories) ? job.categories : {};
    const location = stringOrNull(categories.location);
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob({
          locations: [
            { address: joinAddress(location, job.country), text: location },
            ...[categories.allLocations ?? []].flat().map((text) => ({ text: stringOrNull(text) })),
          ],
        }),
        ...withMetadata("lever", job, valid.title),
        applyUrl: stringOrNull(job.hostedUrl),
        updatedAt: latestDate(job.createdAt),
        raw: job,
      },
    ];
  });
  return { ok: true, jobs };
}
