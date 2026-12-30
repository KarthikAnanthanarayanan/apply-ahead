import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchDescription, fetchJobs, requisitionToJob } from "../oracle.js";
import { settings } from "../../../../../env/server.js";

const realFetch = globalThis.fetch;
const realInterval = settings.syncStartIntervalMs;
before(() => {
  settings.syncStartIntervalMs = 0;
});
after(() => {
  settings.syncStartIntervalMs = realInterval;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Each URL answers with the response its handler gives, and is recorded.
function serve(handler: (url: string) => Response): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string) => {
    asked.push(String(input));
    return handler(String(input));
  }) as typeof fetch;
  return asked;
}

// Oracle Recruiting Cloud's search answer, as its career site reads it (trimmed).
const requisition = (id: number, title: string, location = "Sydney, NSW, Australia") => ({
  Id: String(id),
  Title: title,
  PostedDate: "2027-12-03",
  PrimaryLocation: location,
  PrimaryLocationCountry: location.endsWith("Australia") ? "AU" : "GB",
  WorkplaceType: "Hybrid",
  JobSchedule: null,
  secondaryLocations: [],
});
const answer = (total: number, list: unknown[]) => Response.json({ items: [{ TotalJobsCount: total, requisitionList: list }] });

describe("oracle fetchJobs", () => {
  it("pages through a site's jobs, 100 at a time, until it has them all", async () => {
    const first = Array.from({ length: 100 }, (_, i) => requisition(1000 + i, `Analyst ${i}`));
    const asked = serve((url) =>
      url.includes("offset=0,") ? answer(101, first) : answer(101, [requisition(72523, "Software Automation Engineer")]),
    );
    const res = await fetchJobs("ebuu.fa.ap1/CX", new Set());
    assert.ok(res.ok);
    assert.equal(res.jobs.length, 101);
    assert.equal(asked.length, 2);
    assert.match(asked[0]!, /^https:\/\/ebuu\.fa\.ap1\.oraclecloud\.com\/hcmRestApi\/resources\/latest\/recruitingCEJobRequisitions\?/);
    assert.match(asked[1]!, /finder=findReqs;siteNumber=CX,location=Australia,limit=100,offset=100,/);
    await fetchJobs("ebuu.fa.ap1/CX"); // discovery stops at the first page with an Australian job
    assert.equal(asked.length, 4);
  });

  it("names a discovered company from its careers page", async () => {
    const page = '<meta property="og:site_name" content="Smith &amp; Co External Careers Site"/>';
    serve((url) =>
      url.endsWith("/sites/CX_1") ? new Response(page, { headers: { "Content-Type": "text/html" } }) : answer(1, [requisition(1, "Nurse")]),
    );
    const res = await fetchJobs("ejbe.fa.ap1/CX_1");
    assert.ok(res.ok);
    assert.equal(res.companyName, "Smith & Co External Careers Site");
  });

  it("reads on past a short page, and counts the list as whole when Oracle stops before the total it gave", async () => {
    const asked = serve((url) =>
      url.includes("offset=0,")
        ? answer(500, [requisition(1, "Nurse")])
        : answer(500, url.includes("offset=100,") ? [requisition(2, "Analyst")] : []),
    );
    const res = await fetchJobs("ebuu.fa.ap1/CX", new Set());
    assert.ok(res.ok);
    assert.deepEqual([res.jobs.length, asked.length, Boolean(res.partial)], [2, 3, false]);
  });

  it("maps a requisition: place, posting date, work mode and the job's page on the career site", () => {
    const job = requisitionToJob(
      requisition(72523, "Software Automation Engineer", "Surfers Paradise, QLD, Australia"),
      "ebuu.fa.ap1",
      "CX",
    )!;
    assert.equal(job.city, "Surfers Paradise");
    assert.equal(job.state, "Queensland");
    assert.equal(job.country, "Australia");
    assert.equal(job.applyUrl, "https://ebuu.fa.ap1.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/72523");
    assert.equal(job.metadata.postedAt, "2027-12-03T00:00:00.000Z");
    assert.equal(job.metadata.workMode, "hybrid");
    assert.equal(requisitionToJob(requisition(1, "Director", "London, England, United Kingdom"), "ebuu.fa.ap1", "CX")!.country, null);
    assert.equal(requisitionToJob({ ...requisition(1, "x"), Id: "abc" }, "ebuu.fa.ap1", "CX"), null);
  });

  it("fails, closing nothing, when a page doesn't load or the API changes shape", async () => {
    const first = Array.from({ length: 100 }, (_, i) => requisition(1000 + i, `Analyst ${i}`));
    serve((url) => (url.includes("offset=0,") ? answer(150, first) : new Response("", { status: 404 })));
    assert.deepEqual(await fetchJobs("ebuu.fa.ap1/CX", new Set()), { ok: false, reason: "board not found (404)", status: 404 });
    serve(() => Response.json({ items: [{ jobs: [] }] }));
    assert.equal((await fetchJobs("ebuu.fa.ap1/CX")).ok, false);
    assert.equal((await fetchJobs("westpac")).ok, false, "not a board id");
  });
});

describe("oracle fetchDescription", () => {
  it("joins the ad's description, responsibilities and qualifications, the last two under their own headings", async () => {
    const asked = serve(() =>
      Response.json({
        items: [
          {
            ExternalDescriptionStr: "<p>Join Westpac.</p>",
            ExternalResponsibilitiesStr: "<ul><li>Lend</li></ul>",
            ExternalQualificationsStr: "<ul><li>A degree</li></ul>",
          },
        ],
      }),
    );
    assert.deepEqual(await fetchDescription("ebuu.fa.ap1/CX", "72523"), {
      ok: true,
      description:
        "<p>Join Westpac.</p>\n<h3>Responsibilities</h3><ul><li>Lend</li></ul>\n<h3>Qualifications</h3><ul><li>A degree</li></ul>",
    });
    assert.match(asked[0]!, /finder=ById;Id=%2272523%22,siteNumber=CX$/);
  });
});
