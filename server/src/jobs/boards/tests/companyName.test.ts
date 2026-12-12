import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchJobs } from "../index.js";
import { settings } from "../../../shared/env.js";

const realFetch = globalThis.fetch;
const pageInterval = settings.syncStartIntervalMs;
before(() => (settings.syncStartIntervalMs = 0));
after(() => (settings.syncStartIntervalMs = pageInterval));
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

// Serves each request by the first route whose pattern its URL matches, recording the URLs requested.
function serve(routes: [RegExp, (init?: RequestInit) => Response][]): string[] {
  const requested: string[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requested.push(String(url));
    const route = routes.find(([pattern]) => pattern.test(String(url)));
    return route ? route[1](init) : new Response("", { status: 404 });
  }) as typeof fetch;
  return requested;
}

const sydneyGreenhouseJob = (extra: Record<string, unknown> = {}) => ({
  id: 1,
  title: "Nurse",
  location: { name: "Sydney, Australia" },
  absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
  ...extra,
});

describe("greenhouse company name", () => {
  it("is the company_name its jobs give, with no more requests", async () => {
    const requested = serve([[/\/jobs\?content=true$/, () => json({ jobs: [sydneyGreenhouseJob({ company_name: "Bellroy" })] })]]);
    const res = await fetchJobs("greenhouse", "bellroy");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Bellroy");
    assert.equal(requested.length, 1);
  });

  it("isn't read by the nightly sync, which keeps the name discovery gave: no more requests", async () => {
    const requested = serve([
      [/\/jobs\?content=true$/, () => json({ jobs: [sydneyGreenhouseJob()] })],
      [/\/v1\/boards\/acme$/, () => json({ name: "Acme Robotics", content: "" })],
    ]);
    const res = await fetchJobs("greenhouse", "acme", new Set());
    assert.ok(res.ok);
    assert.equal(res.companyName, undefined);
    assert.equal(requested.length, 1);
  });

  it("is the board's info name when its jobs give none, as the API gives it", async () => {
    const requested = serve([
      [/\/jobs\?content=true$/, () => json({ jobs: [sydneyGreenhouseJob()] })],
      [/\/v1\/boards\/acme$/, () => json({ name: "Acme Robotics", content: "" })],
    ]);
    const res = await fetchJobs("greenhouse", "acme");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Acme Robotics");
    assert.equal(requested.length, 2);
  });

  it("doesn't ask for the name of a board with no Australian job", async () => {
    const requested = serve([[/\/jobs\?content=true$/, () => json({ jobs: [sydneyGreenhouseJob({ location: { name: "London, UK" } })] })]]);
    const res = await fetchJobs("greenhouse", "acme");
    assert.ok(res.ok);
    assert.equal(res.companyName, undefined);
    assert.equal(requested.length, 1);
  });
});

const ashbyBoard = () =>
  json({
    jobs: [{ id: "a", title: "Engineer", location: "Sydney, Australia", jobUrl: "https://jobs.ashbyhq.com/lorikeet/a" }],
  });

describe("ashby company name", () => {
  it("is the hosted board's organisation from its GraphQL API, and no page is read", async () => {
    let sent: unknown;
    const requested = serve([
      [/posting-api\/job-board\/lorikeet$/, ashbyBoard],
      [
        /non-user-graphql/,
        (init) => {
          sent = JSON.parse(String(init!.body)).variables;
          return json({ data: { organization: { name: "Lorikeet" } } });
        },
      ],
    ]);
    const res = await fetchJobs("ashby", "lorikeet");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Lorikeet");
    assert.deepEqual(sent, { organizationHostedJobsPageName: "lorikeet", searchContext: "JobBoard" });
    assert.equal(requested.length, 2);
  });
});

const leverPostings = () =>
  json([
    { id: "1", text: "NOC Engineer", country: "AU", categories: { location: "Sydney" }, hostedUrl: "https://jobs.lever.co/megaport/1" },
  ]);

describe("lever company name", () => {
  it("is none, as Lever's API gives none, and no page is read", async () => {
    const requested = serve([[/api\.lever\.co/, leverPostings]]);
    const res = await fetchJobs("lever", "megaport");
    assert.ok(res.ok);
    assert.equal(res.companyName, undefined);
    assert.equal(requested.length, 1);
  });
});

describe("teamtailor company name", () => {
  const item = { id: "c70", title: "Lead", _jobposting: { jobLocation: { address: { addressLocality: "Sydney", addressCountry: "AU" } } } };

  it("is the hiring organisation in the feed's JobPosting, then the feed's title, with no more requests", async () => {
    const hiring = { ...item, _jobposting: { ...item._jobposting, hiringOrganization: { "@type": "Organization", name: "Bluprintx" } } };
    const requested = serve([[/jobs\.json$/, () => json({ title: "Bluprintx Jobs", items: [hiring] })]]);
    let res = await fetchJobs("teamtailor", "bluprintx");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Bluprintx");
    assert.equal(requested.length, 1);

    serve([[/jobs\.json$/, () => json({ title: "Bluprintx", items: [item] })]]);
    res = await fetchJobs("teamtailor", "bluprintx");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Bluprintx");
  });
});

describe("workable company name", () => {
  const job = { shortcode: "E6B", title: "Panelist", city: "Sydney", country: "Australia" };

  it("is the account's name", async () => {
    serve([[/widget\/accounts\/afg/, () => json({ name: "ApexFocusGroup", jobs: [job] })]]);
    const res = await fetchJobs("workable", "afg");
    assert.ok(res.ok);
    assert.equal(res.companyName, "ApexFocusGroup");
  });
});

const bamboohrList = () =>
  json({
    result: [
      {
        id: "109",
        jobOpeningName: "Coach",
      },
    ],
  });

describe("bamboohr company name", () => {
  it("is the careers company info", async () => {
    serve([
      [/careers\/list$/, bamboohrList],
      [/careers\/109\/detail$/, () => json({ result: { jobOpening: { location: { city: "Sydney", addressCountry: "Australia" } } } })],
      [/careers\/company-info$/, () => json({ meta: [], result: { name: "Hapana", id: "618965" } })],
    ]);
    const res = await fetchJobs("bamboohr", "hapana");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Hapana");
  });
});

describe("workday company name", () => {
  it("is none, as Workday's API gives none, and no page is read", async () => {
    const requested = serve([
      [
        /\/jobs$/,
        () =>
          json({
            total: 1,
            facets: [],
            jobPostings: [{ title: "Scientist", externalPath: "/job/Sydney/Scientist_1", locationsText: "Sydney, Australia" }],
          }),
      ],
    ]);
    const res = await fetchJobs("workday", "abbott.wd5/abbottcareers");
    assert.ok(res.ok);
    assert.equal(res.companyName, undefined);
    assert.equal(requested.length, 1);
  });
});
