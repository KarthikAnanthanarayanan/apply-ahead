import type { FetchedJob, FetchJobsResult } from "../common/types.js";
import { isRecord, latestDate, records, request, stringOrNull, validIdAndTitle } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { joinAddress, placeJob } from "../../ingest/parse/australianLocation.js";

export async function fetchJobs(companyBoardId: string, storedJobIds?: Set<string>): Promise<FetchJobsResult> {
  // A JSON Feed of 100 jobs a page and stop when next_url isn't there
  const jobs: FetchedJob[] = [];
  let feedTitle: unknown = null; // is the company's name: { title: "Bluprintx", items: [...] }
  const first = `https://${encodeURIComponent(companyBoardId)}.teamtailor.com/jobs.json`;
  const origin = URL.parse(first)?.origin; // gets the start of URL (protocol + host), e.g. "https://bluprintx.teamtailor.com"
  let nextPageUrl: string | null = first;
  const seenPageUrls = new Set<string>(); // a broken feed's next_url can loop back to a page already read SO WE CHECK FOR DUPS AND ALSO SO WE DON'T HAVE TO ENFORCE ARTIFICAL CAPS
  for (let page = 0; nextPageUrl; page++) {
    if (seenPageUrls.has(nextPageUrl)) return { ok: false, reason: "the feed's next_url loops" };
    seenPageUrls.add(nextPageUrl);
    if (page > 0) await waitForBoardSlot(paceKey("teamtailor", companyBoardId));
    // next_url comes from the feed, so it's only followed on the board's own host, over https.
    if (!origin || URL.parse(nextPageUrl)?.origin !== origin) return { ok: false, reason: `next_url leaves the board: ${nextPageUrl}` };
    const res = await request(nextPageUrl);
    if (!res.ok) return res;
    if (!isRecord(res.body) || !Array.isArray(res.body.items))
      return { ok: false, reason: "unexpected response shape: expected { items: [...] }" };
    jobs.push(
      ...records(res.body.items).flatMap((item): FetchedJob[] => {
        const valid = validIdAndTitle(item.id, item.title);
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
            updatedAt: latestDate(item.date_modified, item.date_published),
            raw: item,
          },
        ];
      }),
    );
    if (page === 0) feedTitle = res.body.title;
    // Discovery needs only one Australian job
    nextPageUrl = !storedJobIds && jobs.some((job) => job.country !== null) ? null : stringOrNull(res.body.next_url);
  }

  const hiringName = jobs
    .map(({ raw }) =>
      isRecord(raw._jobposting) && isRecord(raw._jobposting.hiringOrganization) ? raw._jobposting.hiringOrganization.name : null,
    )
    .find((name) => stringOrNull(name)); // gets first name so hiring is not an array

  return { ok: true, jobs, companyName: stringOrNull(hiringName) ?? stringOrNull(feedTitle) };
}
