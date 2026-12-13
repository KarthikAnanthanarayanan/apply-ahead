import type { AtsJob, FetchJobsResult } from "../common/types.js";
import { isoDateOrNull, isRecord, records, request, stringOrNull, validJob } from "../common/http.js";
import { paceKey, waitForBoardSlot } from "../common/concurrency.js";
import { withMetadata } from "../../ingest/parse/metadata.js";
import { placeJob } from "../../ingest/parse/location.js";
import { settings } from "../../../shared/env.js";

const API = "https://gateway.prosple.com/graphql";
const ORIGIN = "https://au.prosple.com"; // detail page paths are relative to this
const PAGE_SIZE = 8; // keeps a request under Prosple's 250-field limit
const MIN_READ_SHARE = 0.9; // a run that reads fewer of the roles Prosple lists was cut short
const SALARY_RATES: Record<string, string> = { annually: "year", monthly: "month", weekly: "week", daily: "day", hourly: "hour" };

// Prosple's GraphQL API request type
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

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  if (companyBoardId !== "6") return { ok: false, reason: `not Prosple Australia's board id: ${companyBoardId}` };

  const jobs = new Map<string, AtsJob>(); // key = boardJobId which is unique to prosple and is the unique id for each job
  let total: number | null = null;
  let read = 0;
  let after: string[] | null = null;
  while (true) {
    if (after) await waitForBoardSlot(paceKey("prosple", companyBoardId));
    const parameters = {
      siteID: companyBoardId,
      includeExpired: false,
      locationFilter: { location: "Australia" },
      range: { limit: PAGE_SIZE, ...(after ? { searchAfter: after } : { offset: 0 }) },
      sortBy: { criteria: "NEWEST_OPPORTUNITIES", direction: "DESC" },
    };
    const res = await request(API, {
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

  if (read < total * MIN_READ_SHARE) return { ok: false, reason: `read ${read} of the ${total} roles Prosple lists` }; // likely the server messed up and we couldn't read everything
  return { ok: true, jobs: [...jobs.values()] };
}

export function toJob(opportunity: Record<string, unknown>, now: number): AtsJob | null {
  const valid = validJob(opportunity.id, opportunity.title);
  const closesAt = isoDateOrNull(opportunity.applicationsCloseDate);
  if (!valid || opportunity.expired === true || (closesAt && Date.parse(closesAt) < now)) return null;

  const locations = records(opportunity.geoAddresses).flatMap(
    (a) => [a.locality, a.region, a.country].map(stringOrNull).filter(Boolean).join(", ") || stringOrNull(a.label) || [],
  );
  const remoteCountries = records(opportunity.remoteCountries).flatMap((c) => stringOrNull(c.country) ?? []);
  const employer = isRecord(opportunity.parentEmployer) ? stringOrNull(opportunity.parentEmployer.title) : null;
  const overview = isRecord(opportunity.overview) ? stringOrNull(opportunity.overview.fullText) : null;
  const pay = salaryLine(opportunity);
  const path = stringOrNull(opportunity.detailPageURL);

  const opened = isoDateOrNull(opportunity.applicationsOpenDate);
  const created = isoDateOrNull(Number(opportunity.created) * 1000 || opportunity.created); // epoch seconds, as text
  const raw = { ...opportunity, description: [overview, pay && `<p>${pay}</p>`].filter(Boolean).join("\n") || null };
  return {
    boardJobId: valid.id,
    title: valid.title,
    // a remote role open to people in Australia counts as Australia's, with no city
    ...placeJob({ locations: [...locations, ...remoteCountries].map((text) => ({ text })) }),
    ...withMetadata("prosple", raw, valid.title),
    companyName: employer,
    applyUrl: (path && URL.parse(path, ORIGIN)?.href) ?? null,
    // until applications open, a role is dated when Prosple added it
    updatedAt: opened && Date.parse(opened) <= now ? opened : created,
    raw,
  };
}

// "Salary: $69,761 - $94,270 AUD per year", "Unpaid", or null
function salaryLine(opportunity: Record<string, unknown>): string | null {
  const salary = isRecord(opportunity.salary) ? opportunity.salary : {};
  if (salary.type === "unpaid") return "Unpaid";
  const aud = isRecord(salary.currency) && salary.currency.label === "AUD";
  const rate = SALARY_RATES[String(salary.rate)];
  const amounts = [opportunity.minSalary, opportunity.maxSalary].flatMap((n) =>
    typeof n === "number" && n > 0 ? `$${n.toLocaleString("en-AU")}` : [],
  );
  if (!aud || !rate || opportunity.hideSalary === true || amounts.length === 0) return null;
  return `Salary: ${[...new Set(amounts)].join(" - ")} AUD per ${rate}`;
}
