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

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  // A JSON Feed of 100 jobs a page; next_url is there until the last page.
  const items: Record<string, unknown>[] = [];
  let feedTitle: unknown = null; // the feed's title is the company's name: { title: "Bluprintx", items: [...] }
  const first = `https://${encodeURIComponent(companyBoardId)}.teamtailor.com/jobs.json`;
  const origin = URL.parse(first)?.origin;
  let next: string | null = first;
  const seen = new Set<string>(); // a broken feed's next_url can loop back to a page already read
  for (let page = 0; next; page++) {
    if (seen.has(next)) return { ok: false, reason: "the feed's next_url loops" };
    seen.add(next);
    if (page > 0) await waitForBoardSlot("teamtailor");
    // next_url comes from the feed, so it's only followed on the board's own host, over https.
    if (!origin || URL.parse(next)?.origin !== origin) return { ok: false, reason: `next_url leaves the board: ${next}` };
    const res = await request(next);
    if (!res.ok) return res;
    if (!isRecord(res.body) || !Array.isArray(res.body.items)) return unexpectedShape("{ items: [...] }");
    items.push(...records(res.body.items));
    if (page === 0) feedTitle = res.body.title;
    next = stringOrNull(res.body.next_url);
  }

  const jobs = items.flatMap((item): AtsJob[] => {
    const valid = validJob(item.id, item.title);
    if (!valid) return [];
    // The schema.org JobPosting embedded in each item: its addresses, then the countries applicants must be in.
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
  });
  // Each item's JobPosting names its hiring organisation, and the feed's title is the company.
  const hiring = items
    .map((item) =>
      isRecord(item._jobposting) && isRecord(item._jobposting.hiringOrganization) ? item._jobposting.hiringOrganization.name : null,
    )
    .find((name) => stringOrNull(name));
  return { ok: true, jobs, companyName: stringOrNull(hiring) ?? stringOrNull(feedTitle) };
}
