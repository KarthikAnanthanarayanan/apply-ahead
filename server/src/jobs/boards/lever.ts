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
  // Handle eu and normal lever lookups
  const eu = companyBoardId.startsWith("eu/");
  const [api, slug] = eu ? ["api.eu.lever.co", companyBoardId.slice(3)] : ["api.lever.co", companyBoardId];
  // The whole list in one request: Jobgether's is 42MB, so Lever gets a longer timeout than other boards.
  const res = await request(`https://${api}/v0/postings/${encodeURIComponent(slug)}?mode=json`, { timeoutMs: 120_000 });
  if (!res.ok) return res;
  if (!Array.isArray(res.body)) return unexpectedShape("an array of postings");

  const jobs = records(res.body).flatMap((job): AtsJob[] => {
    const valid = validJob(job.id, job.text);
    if (!valid) return [];
    const categories = isRecord(job.categories) ? job.categories : {};
    // allLocations lists every location, the primary one included.
    const allLocations = Array.isArray(categories.allLocations) ? categories.allLocations.map(stringOrNull) : [];
    const location = stringOrNull(categories.location) ?? allLocations[0] ?? null;
    // country is the primary location's ISO code, so with the location's text it makes a structured address.
    const country = stringOrNull(job.country);
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        ...placeJob({
          locations: [{ address: country && joinAddress(location, country), text: location }, ...allLocations.map((text) => ({ text }))],
        }),
        ...withMetadata("lever", job, valid.title),
        applyUrl: stringOrNull(job.hostedUrl),
        // Lever gives only createdAt, the posting date.
        updatedAt: jobDate(job.createdAt),
        raw: job,
      },
    ];
  });
  return { ok: true, jobs };
}
