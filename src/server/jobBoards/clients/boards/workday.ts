import type { FetchedJob, FetchDescriptionResult, FetchJobsResult } from "../common/types.js";
import { isRecord, records, request, stringOrNull, validIdAndTitle } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { postedDaysAgo, withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { placeJob, textPlace } from "../../ingest/parse/australianLocation.js";

const PAGE_SIZE = 20; // Workday rejects a larger limit with 400.
const MAX_POSTINGS = 2_000; // Workday's total stops here

type AppliedFacets = Record<string, string[]>; // filter: value to match (e.g. location: AUS)

export async function fetchJobs(companyBoardId: string, storedJobIds?: Set<string>): Promise<FetchJobsResult> {
  const boardParts = parseBoardId(companyBoardId);
  if (!boardParts.ok) return boardParts;
  const { host, site, origin } = boardParts;
  const url = `${origin}/wday/cxs/${host}/${site}/jobs`;

  const first = await fetchPage(url, {}, 0); // its facets say which location values are Australian so we must fetch it first
  if (!first.ok) return first;

  // Turns nested facet data structure into a flat map
  const locationFacets = facetValues("", first.facets).filter((value) => /location|country/i.test(value.parameter));

  // [
  //   { parameter: "locationCountry", id: "au",  descriptor: "Australia" },
  //   { parameter: "locations",       id: "syd", descriptor: "Sydney, Australia" }
  // ]
  const australianFacets = locationFacets.filter((value) => textPlace(value.descriptor)?.named); // only get AUS facet as seen above
  const countryFacet = australianFacets.find(
    (value) => /country/i.test(value.parameter) || (value.parameter !== "locations" && /^\s*australia\s*$/i.test(value.descriptor)),
  );
  const placesOnly = !countryFacet && !locationFacets.some((value) => /country/i.test(value.parameter));
  const readWhole =
    placesOnly &&
    storedJobIds !== undefined &&
    first.total < MAX_POSTINGS &&
    (storedJobIds.size > 0 || locationFacets.some((value) => textPlace(value.descriptor)));
  const parameter = (countryFacet ?? australianFacets[0])?.parameter; // keep only the first param
  const australiaFilter: AppliedFacets | null =
    parameter && !readWhole
      ? { [parameter]: australianFacets.filter((value) => value.parameter === parameter).map((value) => value.id) }
      : null; // { locationCountry: ["au"] }
  if (!australiaFilter && !readWhole && locationFacets.length > 0) return { ok: true, jobs: [], partial: placesOnly }; // no aus jobs

  // fetches page witht he given facet
  const startPage = australiaFilter ? await fetchPage(url, australiaFilter, 0) : first;
  if (!startPage.ok) return startPage;
  const limit = Math.min(startPage.total, MAX_POSTINGS);
  const jobs: FetchedJob[] = [];
  let postings = startPage.postings;
  let readCount = 0;
  for (let offset = PAGE_SIZE; postings.length > 0; offset += PAGE_SIZE) {
    readCount += postings.length;
    jobs.push(
      ...postings.flatMap((posting): FetchedJob[] => {
        const valid = validIdAndTitle(posting.externalPath, posting.title);
        if (!valid) return [];
        // Just remove posted_on when it is lkike posted 3 days ago as that will change every night and thus content_hash will change so we refetch unessasaryily
        const { postedOn: _, ...boardData } = posting;
        const postedOn = stringOrNull(posting.postedOn);
        const postedOverDays = postedOn?.match(/(\d+)\s*\+\s+days?\s+ago/i);
        const locationText = stringOrNull(posting.locationsText);
        return [
          {
            boardJobId: valid.id,
            title: valid.title,
            // locationsText is one place ("Sydney, Australia") or a count ("3 Locations"). When its a count,
            ...placeJob([
              { text: locationText }, // "Sydney, Australia", or only a count: "3 Locations"
              { text: placeFromPath(valid.id) }, // "/job/Sydney-NSW-Australia/..." -> "Sydney NSW Australia"
              ...(australiaFilter ? [{ country: "Australia" }] : []), // every job under the Australian facet is in Australia
            ]),
            ...withMetadata("workday", posting, postedOn),
            applyUrl: `${origin}/${site}${valid.id}`,
            // if it has + in itand if the company has known job ids, then say null becuase its already stored, if not guess its plus 1
            updatedAt: postedOverDays
              ? storedJobIds?.has(valid.id)
                ? null
                : postedDaysAgo(`${Number(postedOverDays[1]) + 1} days ago`)
              : postedDaysAgo(postedOn),
            raw: boardData,
          },
        ];
      }),
    );
    // Discovery needs only one Australian job, and every job under the Australian facet is one.
    if (offset >= limit || (!storedJobIds && jobs.some((job) => job.country !== null))) break;
    await waitForBoardSlot(paceKey("workday", companyBoardId));
    const page = await fetchPage(url, australiaFilter ?? {}, offset);
    if (!page.ok) return page;
    postings = page.postings;
  }

  // jobs that are put into a seperate list if we couldn't work out their countries AND australianFilter was off meaning if could be aus
  const unplacedIds = australiaFilter ? [] : jobs.filter((job) => job.country === null).map((job) => job.boardJobId);
  return { ok: true, jobs, unplacedIds, partial: readCount < limit || (placesOnly && first.total >= MAX_POSTINGS) };
}

// DFS destructuring
// Flattens nested facets (DFS), tagging each option with the nearest filter name above it.
//
// in:
// [
//   { facetParameter: "locationMainGroup", values: [
//       { facetParameter: "locationRegion", values: [
//           { values: [                                   // no name → keeps "locationRegion"
//               { facetParameter: "locationCountry", values: [
//                   { id: "au", descriptor: "Australia" },
//                   { id: "nz", descriptor: "New Zealand" }
//               ]},
//               { id: "apac", descriptor: "Asia Pacific" }
//           ]}
//       ]},
//       { id: "rem", descriptor: "Remote" }
//   ]}
// ]
//
// out:
// [
//   { parameter: "locationCountry",   id: "au",   descriptor: "Australia" },
//   { parameter: "locationCountry",   id: "nz",   descriptor: "New Zealand" },
//   { parameter: "locationRegion",    id: "apac", descriptor: "Asia Pacific" },
//   { parameter: "locationMainGroup", id: "rem",  descriptor: "Remote" }
// ]
function facetValues(parameter: string, list: unknown): { parameter: string; id: string; descriptor: string }[] {
  return records(list).flatMap((value) => {
    if (Array.isArray(value.values)) return facetValues(String(value.facetParameter ?? parameter), value.values);
    if (typeof value.id !== "string" || typeof value.descriptor !== "string") return []; // drop if id, descriptor NOT STRING
    return [{ parameter, id: value.id, descriptor: value.descriptor }];
  });
}

// The listing has no descriptions; each job's detail is at the same path as its posting under /wday/cxs.
export async function fetchDescription(companyBoardId: string, externalPath: string): Promise<FetchDescriptionResult> {
  const boardParts = parseBoardId(companyBoardId);
  if (!boardParts.ok) return boardParts;
  const res = await request(`${boardParts.origin}/wday/cxs/${boardParts.host}/${boardParts.site}${externalPath}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  if (!isRecord(res.body) || !isRecord(res.body.jobPostingInfo))
    return { ok: false, reason: "unexpected response shape: expected { jobPostingInfo: {...} }" };
  const { jobDescription, country, additionalLocations } = res.body.jobPostingInfo;
  const alsoAustralian =
    Array.isArray(additionalLocations) && additionalLocations.some((place) => /australia/i.test(place) || textPlace(place)?.city);
  return {
    ok: true,
    description: stringOrNull(jobDescription),
    overseas: isRecord(country) && country.descriptor !== "Australia" && !alsoAustralian,
  };
}

// returns URL details
function parseBoardId(companyBoardId: string): { ok: true; host: string; site: string; origin: string } | { ok: false; reason: string } {
  const [, host, dataCentre, site] = companyBoardId.match(/^([a-z0-9-]+)\.(wd\d+)\/([\w-]+)$/i) ?? []; // ["canva.wd3/careers", "canva", "wd3", "careers"]
  if (!host || !dataCentre || !site) {
    return { ok: false, reason: `invalid board id "${companyBoardId}", expected "host.wd5/site"` };
  }
  return { ok: true, host, site, origin: `https://${host}.${dataCentre}.myworkdayjobs.com` };
}

// "/job/Sydney-NSW-Australia/Nurse_JR1" -> "Sydney NSW Australia".
export function placeFromPath(externalPath: string): string | null {
  const [, segment] = externalPath.match(/^\/job\/([^/]+)\//) ?? []; // gets places out by following workday's URL format
  if (!segment) return null;
  const parts = segment
    .split("---")
    .map((part) => part.replace(/-+/g, " ").trim())
    .filter(Boolean);
  return parts.join(" - ") || null;
}

// HTTP wrapper
async function fetchPage(url: string, appliedFacets: AppliedFacets, offset: number) {
  const res = await request(url, { limit: PAGE_SIZE, offset, appliedFacets });
  if (!res.ok) return res;
  if (!isRecord(res.body) || !Array.isArray(res.body.jobPostings))
    return { ok: false as const, reason: "unexpected response shape: expected { jobPostings: [...] }" };
  return {
    ok: true as const,
    postings: records(res.body.jobPostings),
    total: typeof res.body.total === "number" ? res.body.total : 0,
    facets: records(res.body.facets),
  };
}
