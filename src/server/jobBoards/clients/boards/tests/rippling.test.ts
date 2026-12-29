import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchDescription, fetchJobs } from "../rippling.js";
import { settings } from "../../../../../env/server.js";

const realFetch = globalThis.fetch;
const pageInterval = settings.syncStartIntervalMs;
before(() => (settings.syncStartIntervalMs = 0));
after(() => (settings.syncStartIntervalMs = pageInterval));
afterEach(() => (globalThis.fetch = realFetch));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const item = (id: string, place: Record<string, unknown>) => ({
  id,
  name: "Electronics Engineer",
  url: `https://ats.rippling.com/acme/jobs/${id}`,
  locations: [place],
});
const melbourne = {
  name: "Port Melbourne, VIC",
  country: "Australia",
  countryCode: "AU",
  state: "Victoria",
  city: "Port Melbourne",
  workplaceType: "ON_SITE",
};
const remoteUs = {
  name: "Remote (United States)",
  country: "United States",
  countryCode: "US",
  state: null,
  city: null,
  workplaceType: "REMOTE",
};

describe("rippling fetchJobs", () => {
  it("makes each location's entry its own job, and names the company from a job's detail", async () => {
    globalThis.fetch = (async (url: string) =>
      String(url).includes("/jobs?")
        ? json({
            items: [item("a", remoteUs), item("a", melbourne), item("b", remoteUs)],
            page: 0,
            pageSize: 1000,
            totalItems: 3,
            totalPages: 1,
          })
        : json({ companyName: "Acme Robotics", description: {} })) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => [j.boardJobId, j.country, j.city, j.metadata.workMode === "remote"]),
      [
        ["a/", null, null, true],
        ["a/Port Melbourne", "Australia", "Port Melbourne", false],
        ["b/", null, null, true],
      ],
    );
    assert.equal(res.jobs[0]!.updatedAt, null);
    assert.equal(res.companyName, "Acme Robotics");
  });

  it("pages through the board", async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(String(url));
      const page = Number(new URL(String(url)).searchParams.get("page"));
      return json({ items: [item(`j${page}`, remoteUs)], page, totalPages: 2 });
    }) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.deepEqual(requested, [
      "https://api.rippling.com/platform/api/ats/v2/board/acme/jobs?pageSize=1000&page=0",
      "https://api.rippling.com/platform/api/ats/v2/board/acme/jobs?pageSize=1000&page=1",
    ]);
  });

  it("counts the list as whole when it ends before the number of pages it gave", async () => {
    let requests = 0;
    globalThis.fetch = (async () => json({ items: requests++ ? [] : [item("j1", remoteUs)], totalPages: 5 })) as typeof fetch;
    const res = await fetchJobs("acme", new Set());
    assert.ok(res.ok);
    assert.deepEqual([res.jobs.length, requests, Boolean(res.partial)], [1, 2, false]);
  });

  it("fails when Rippling asks for authentication or answers with a page", async () => {
    globalThis.fetch = (async () => new Response("", { status: 403, statusText: "Forbidden" })) as typeof fetch;
    let res = await fetchJobs("acme");
    assert.deepEqual(res, { ok: false, reason: "HTTP 403 Forbidden", status: 403 });
    globalThis.fetch = (async () => new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } })) as typeof fetch;
    res = await fetchJobs("acme");
    assert.deepEqual(res, { ok: false, reason: "unexpected response shape: expected { items: [...] }" });
  });

  it("says a board that doesn't exist isn't found", async () => {
    globalThis.fetch = (async () => json({ error_code: "RESOURCE_NOT_FOUND" }, 404)) as typeof fetch;
    const res = await fetchJobs("nobody");
    assert.match(res.ok ? "" : res.reason, /not found/);
  });
});

describe("rippling fetchDescription", () => {
  it("is the role's ad, without the company's blurb", async () => {
    globalThis.fetch = (async () => json({ description: { company: "<p>About us</p>", role: "<p>Design circuits</p>" } })) as typeof fetch;
    assert.deepEqual(await fetchDescription("acme", "a"), { ok: true, description: "<p>Design circuits</p>" });
  });
});
