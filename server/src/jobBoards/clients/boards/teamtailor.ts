import type { AtsJob, FetchJobsResult } from "../common/types.js";
import { isRecord, jobDate, records, request, stringOrNull, validJob } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { joinAddress, placeJob } from "../../ingest/parse/australianLocation.js";

export async function fetchJobs(companyBoardId: string, knownIds?: Set<string>): Promise<FetchJobsResult> {
  // A JSON Feed of 100 jobs a page and stop when next_url isn't there
  const jobs: AtsJob[] = [];
  let feedTitle: unknown = null; // is the company's name: { title: "Bluprintx", items: [...] }
  const first = `https://${encodeURIComponent(companyBoardId)}.teamtailor.com/jobs.json`;
  const origin = URL.parse(first)?.origin; // gets the start of URL (protocol + host), e.g. "https://bluprintx.teamtailor.com"
  let next: string | null = first;
  const seen = new Set<string>(); // a broken feed's next_url can loop back to a page already read SO WE CHECK FOR DUPS AND ALSO SO WE DON'T HAVE TO ENFORCE ARTIFICAL CAPS
  for (let page = 0; next; page++) {
    if (seen.has(next)) return { ok: false, reason: "the feed's next_url loops" };
    seen.add(next);
    if (page > 0) await waitForBoardSlot(paceKey("teamtailor", companyBoardId));
    // next_url comes from the feed, so it's only followed on the board's own host, over https.
    if (!origin || URL.parse(next)?.origin !== origin) return { ok: false, reason: `next_url leaves the board: ${next}` };
    const res = await request(next);
    if (!res.ok) return res;
    if (!isRecord(res.body) || !Array.isArray(res.body.items))
      return { ok: false, reason: "unexpected response shape: expected { items: [...] }" };
    jobs.push(
      ...records(res.body.items).flatMap((item): AtsJob[] => {
        const valid = validJob(item.id, item.title);
        if (!valid) return [];
        const posting = isRecord(item._jobposting) ? item._jobposting : {};
        const addresses = records(posting.jobLocation).map((location) => (isRecord(location.address) ? location.address : {}));
        return [
          {
            boardJobId: valid.id,
            title: valid.title,
            ...placeJob({
              locations: [
                ...addresses.map((address) => ({
                  address: joinAddress(address.addressLocality, address.addressRegion, address.addressCountry),
                })),
                ...records(posting.applicantLocationRequirements).map((country) => ({
                  address: stringOrNull(country.name),
                })),
              ],
            }),
            ...withMetadata("teamtailor", item, valid.title),
            applyUrl: stringOrNull(item.url),
            updatedAt: jobDate(item.date_modified, item.date_published),
            raw: item,
          },
        ];
      }),
    );
    if (page === 0) feedTitle = res.body.title;
    // Discovery needs only one Australian job
    next = !knownIds && jobs.some((job) => job.country !== null) ? null : stringOrNull(res.body.next_url);
  }

  const hiring = jobs
    .map(({ raw }) =>
      isRecord(raw._jobposting) && isRecord(raw._jobposting.hiringOrganization) ? raw._jobposting.hiringOrganization.name : null,
    )
    .find((name) => stringOrNull(name)); // gets first name so hiring is not an array

  return { ok: true, jobs, companyName: stringOrNull(hiring) ?? stringOrNull(feedTitle) };
}
