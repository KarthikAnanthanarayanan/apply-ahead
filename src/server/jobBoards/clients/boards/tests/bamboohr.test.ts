import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchJobs } from "../bamboohr.js";
import { settings } from "../../../../../env/server.js";

const realFetch = globalThis.fetch;
const pageInterval = settings.syncStartIntervalMs;
const retries = settings.boardRequestRetries;
before(() => (settings.syncStartIntervalMs = settings.boardRequestRetries = 0));
after(() => ((settings.syncStartIntervalMs = pageInterval), (settings.boardRequestRetries = retries)));
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

function serve(listed: Record<string, unknown>[], details: Record<string, Record<string, unknown>>) {
  globalThis.fetch = (async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/careers/list") return json({ result: listed });
    const [, id] = path.match(/^\/careers\/(\w+)\/detail$/) ?? [];
    if (id && details[id]) return json({ result: { jobOpening: { description: `<p>${id}</p>`, location: details[id] } } });
    return new Response("", { status: 404 });
  }) as typeof fetch;
}

const job = (id: string) => ({ id, jobOpeningName: "Front Office Agent" });

describe("bamboohr placing a job from its detail", () => {
  it("drops a job its detail places in another country (Sandy Lane's St. James, Barbados)", async () => {
    serve([job("55")], { "55": { city: "St. James", state: null, postalCode: "BB24024", addressCountry: "Barbados" } });
    const res = await fetchJobs("sandylane");
    assert.ok(res.ok);
    assert.equal(res.jobs[0]!.country, null);
  });

  it("drops one in Accra's Airport West, not Melbourne's (Complete Farmer)", async () => {
    serve([job("36")], { "36": { city: "Airport West", state: null, postalCode: "00233", addressCountry: "Ghana" } });
    const res = await fetchJobs("completefarmer");
    assert.ok(res.ok);
    assert.equal(res.jobs[0]!.country, null);
  });

  it("keeps one its detail places in Australia, with the detail's description", async () => {
    serve([job("60")], { "60": { city: "Riverstone", state: null, postalCode: "2765", addressCountry: "Australia" } });
    const res = await fetchJobs("nwcc");
    assert.ok(res.ok);
    assert.deepEqual([res.jobs[0]!.city, res.jobs[0]!.state, res.jobs[0]!.country], ["Riverstone", null, "Australia"]);
    assert.equal(res.jobs[0]!.raw.description, "<p>60</p>");
  });

  it("skips a job whose detail is gone (closed since the list was read) and keeps the rest", async () => {
    serve([job("60"), job("61")], { "60": { city: "Riverstone", state: null, postalCode: "2765", addressCountry: "Australia" } });
    const res = await fetchJobs("nwcc");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => j.boardJobId),
      ["60"],
    );
  });

  it("skips a job whose detail is broken and keeps the rest, but fails when rate limited", async () => {
    serve([job("60"), job("61")], { "60": { city: "Riverstone", state: null, postalCode: "2765", addressCountry: "Australia" } });
    const served = globalThis.fetch;
    for (const broken of [json({ result: [] }), new Response("", { status: 500 }), new Response("", { status: 403 })]) {
      globalThis.fetch = ((url: string) => (url.endsWith("/61/detail") ? Promise.resolve(broken) : served(url))) as typeof fetch;
      const res = await fetchJobs("nwcc", new Set());
      assert.ok(res.ok);
      assert.deepEqual(
        res.jobs.map((j) => j.boardJobId),
        ["60"],
      );
    }
    globalThis.fetch = ((url: string) =>
      url.endsWith("/61/detail") ? Promise.resolve(new Response("", { status: 429 })) : served(url)) as typeof fetch;
    assert.equal((await fetchJobs("nwcc", new Set())).ok, false);
  });

  it("sends no detail request for a stored job: its list town places it and ingest keeps its description", async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(new URL(url).pathname);
      return json({ result: [{ ...job("60"), location: { city: "Riverstone", state: null } }] });
    }) as typeof fetch;
    const res = await fetchJobs("nwcc", new Set(["60"]));
    assert.ok(res.ok);
    assert.deepEqual(requested, ["/careers/list"]);
    assert.deepEqual([res.jobs[0]!.city, res.jobs[0]!.state, res.jobs[0]!.country], ["Riverstone", null, "Australia"]);
    assert.equal(res.jobs[0]!.raw.description, undefined);
  });

  it("sends no detail request for a job its list places in another country, nor, in discovery, after an Australian job", async () => {
    const requested: string[] = [];
    const australia = { city: "Riverstone", state: null, postalCode: "2765", addressCountry: "Australia" };
    serve([{ ...job("50"), atsLocation: { country: "United Kingdom" } }, job("60"), job("61")], {
      "50": { ...australia, addressCountry: "United Kingdom" },
      "60": australia,
      "61": australia,
    });
    const served = globalThis.fetch;
    globalThis.fetch = ((url: string) => (requested.push(new URL(url).pathname), served(url))) as typeof fetch;
    const res = await fetchJobs("nwcc");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => j.boardJobId),
      ["60"],
    );
    assert.deepEqual(requested, ["/careers/list", "/careers/60/detail", "/careers/company-info"]);
  });
});
