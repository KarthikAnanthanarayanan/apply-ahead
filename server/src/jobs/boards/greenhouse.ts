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
import { placeJob } from "../location/normalise.js";

export async function fetchJobs(companyBoardId: string, knownIds?: Set<string>): Promise<FetchJobsResult> {
  const boardUrl = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(companyBoardId)}`;
  const res = await request(`${boardUrl}/jobs?content=true`);
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobs)) return unexpectedShape("{ jobs: [...] }");

  const jobs = records(res.body.jobs).flatMap((job): AtsJob[] => {
    const valid = validJob(job.id, job.title);
    if (!valid) return [];
    const location = isRecord(job.location) ? stringOrNull(job.location.name) : null;
    return [
      {
        boardJobId: valid.id,
        title: valid.title,
        // An office's address, then its name: { name: "Remote Australia" } has no address.
        ...placeJob({
          locations: [{ text: location }],
          offices: records(job.offices).map((office) => ({
            address: stringOrNull(office.location),
            text: stringOrNull(office.name),
          })),
        }),
        // Greenhouse has no remote field, only the location's text: "Remote - Australia".
        ...withMetadata("greenhouse", job, valid.title),
        applyUrl: stringOrNull(job.absolute_url),
        // updated_at moves when the job is edited or reposted; first_published is the original posting date.
        updatedAt: jobDate(job.updated_at, job.first_published),
        raw: job,
      },
    ];
  });
  // Each job gives the board's company_name; the board's info has it too: { name: "Bellroy" }.
  const listed = records(res.body.jobs)
    .map((job) => stringOrNull(job.company_name))
    .find(Boolean);
  // Only discovery asks the board for its name, and only of a board with an Australian job.
  if (listed || knownIds || !jobs.some((job) => job.country !== null)) return { ok: true, jobs, companyName: listed };
  await waitForBoardSlot("greenhouse");
  const info = await request(boardUrl, { once: true });
  return { ok: true, jobs, companyName: info.ok && isRecord(info.body) ? stringOrNull(info.body.name) : null };
}
