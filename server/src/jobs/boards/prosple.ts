import { waitForBoardSlot } from "./shared/boardTurn.js";
import { isoDateOrNull, isRecord, records, request, stringOrNull, validJob, type AtsJob, type FetchJobsResult } from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { placeJob } from "../location/normalise.js";
import { settings } from "../../shared/env.js";

// Prosple's GraphQL API: every open role in Australia, of every opportunity type (site "6"), 8 roles a page so a request
// stays under Prosple's 250-field limit. Every request carries our client id and secret.
export const ENDPOINT = "https://gateway.prosple.com/graphql";
const ORIGIN = "https://au.prosple.com";
const PAGE_SIZE = 8;
// A run that reads far fewer roles than Prosple said it has stopped early: it fails, so nothing is closed for it.
const MIN_READ_SHARE = 0.9;

const QUERY = `query Opportunities($parameters: OpportunitiesSearchInput!) {
  opportunitiesSearch(parameters: $parameters) {
    resultCount
    searchAfter
    opportunities {
      id
      title
      detailPageURL
      created
      applicationsOpenDate
      applicationsCloseDate
      expired
      workMode
      opportunityTypes { label }
      parentEmployer { title }
      geoAddresses { label locality region country }
      remoteCountries { country }
      overview { fullText }
      minSalary
      maxSalary
      hideSalary
      salary { type rate currency { label } }
    }
  }
}`;

export async function fetchJobs(siteId: string): Promise<FetchJobsResult> {
  if (siteId !== "6") return { ok: false, reason: `not Prosple Australia's site id: ${siteId}` };

  const jobs = new Map<string, AtsJob>();
  let total: number | null = null;
  let read = 0;
  let after: string[] | null = null;
  for (;;) {
    if (after) await waitForBoardSlot("prosple");
    const parameters = {
      siteID: siteId,
      includeExpired: false,
      locationFilter: { location: "Australia" },
      range: after ? { limit: PAGE_SIZE, searchAfter: after } : { limit: PAGE_SIZE, offset: 0 },
      sortBy: { criteria: "NEWEST_OPPORTUNITIES", direction: "DESC" },
    };
    const res = await request(ENDPOINT, {
      post: { query: QUERY, variables: { parameters } },
      headers: { "x-prosple-client-id": settings.prospleClientId, "x-prosple-client-secret": settings.prospleClientSecret },
    });
    if (!res.ok) return res;
    const body = isRecord(res.body) ? res.body : {};
    const errors = records(body.errors);
    if (errors.length > 0) return { ok: false, reason: `Prosple: ${errors.map((e) => stringOrNull(e.message) ?? "error").join("; ")}` };
    const results = isRecord(body.data) && isRecord(body.data.opportunitiesSearch) ? body.data.opportunitiesSearch : null;
    if (!results || typeof results.resultCount !== "number" || !Array.isArray(results.opportunities))
      return { ok: false, reason: "Prosple's answer has changed shape" };
    const opportunities = records(results.opportunities);
    total ??= results.resultCount;
    read += opportunities.length;
    for (const opportunity of opportunities) {
      const job = toJob(opportunity, Date.now());
      if (job && !jobs.has(job.boardJobId)) jobs.set(job.boardJobId, job);
    }
    const cursor = Array.isArray(results.searchAfter) ? results.searchAfter.filter((v): v is string => typeof v === "string") : [];
    if (opportunities.length === 0 || cursor.length === 0 || read >= total) break;
    after = cursor;
  }
  if (read < total * MIN_READ_SHARE) return { ok: false, reason: `read ${read} of the ${total} roles Prosple lists` };
  return { ok: true, jobs: [...jobs.values()] };
}

const SALARY_RATES: Record<string, string> = { annually: "year", monthly: "month", weekly: "week", daily: "day", hourly: "hour" };

export function toJob(opportunity: Record<string, unknown>, now: number): AtsJob | null {
  const valid = validJob(opportunity.id, opportunity.title);
  if (!valid || opportunity.expired === true) return null;
  const closesAt = isoDateOrNull(opportunity.applicationsCloseDate);
  if (closesAt && Date.parse(closesAt) < now) return null;
  const addresses = records(opportunity.geoAddresses);
  const remoteCountries = records(opportunity.remoteCountries).flatMap((c) => stringOrNull(c.country) ?? []);
  const places = addresses.map(
    (a) => [a.locality, a.region, a.country].map(stringOrNull).filter(Boolean).join(", ") || stringOrNull(a.label),
  );
  const employer = isRecord(opportunity.parentEmployer) ? stringOrNull(opportunity.parentEmployer.title) : null;
  const path = stringOrNull(opportunity.detailPageURL);
  // Its salary, as a line of the ad the pay reader understands: "Salary: $69,761 - $94,270 AUD per year".
  const salary = isRecord(opportunity.salary) ? opportunity.salary : {};
  const rate =
    isRecord(salary.currency) && salary.currency.label === "AUD" && opportunity.hideSalary !== true && SALARY_RATES[String(salary.rate)];
  const amounts = [opportunity.minSalary, opportunity.maxSalary].flatMap((n) =>
    typeof n === "number" && n > 0 ? `$${n.toLocaleString("en-AU")}` : [],
  );
  const pay = rate && amounts.length > 0 && `Salary: ${[...new Set(amounts)].join(" - ")} AUD per ${rate}`;
  const salaryLine = salary.type === "unpaid" ? "Unpaid" : pay;
  const overview = isRecord(opportunity.overview) ? stringOrNull(opportunity.overview.fullText) : null;
  const raw = {
    id: valid.id,
    title: valid.title,
    employer,
    detail_page: path,
    created: isoDateOrNull(Number(opportunity.created) * 1000 || opportunity.created), // epoch seconds, as text
    applications_open: isoDateOrNull(opportunity.applicationsOpenDate),
    closes_at: closesAt,
    opportunity_types: records(opportunity.opportunityTypes).flatMap((t) => stringOrNull(t.label) ?? []),
    work_mode: stringOrNull(opportunity.workMode),
    locations: places.filter((p): p is string => !!p),
    remote_countries: remoteCountries,
    description: [overview, salaryLine && `<p>${salaryLine}</p>`].filter(Boolean).join("\n") || null,
  };
  return {
    boardJobId: valid.id,
    title: valid.title,
    // A remote role open to people in Australia is Australia's, with no city.
    ...placeJob({ locations: [...raw.locations, ...remoteCountries].map((text) => ({ text })) }),
    ...withMetadata("prosple", raw, valid.title),
    companyName: employer,
    applyUrl: path && URL.canParse(path, ORIGIN) ? new URL(path, ORIGIN).href : null,
    // Applications may open later than the role is listed: until they do, it's dated when Prosple added it.
    updatedAt: raw.applications_open && Date.parse(raw.applications_open) <= now ? raw.applications_open : raw.created,
    raw,
  };
}
