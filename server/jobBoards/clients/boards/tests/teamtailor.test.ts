import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { fetchJobs } from "../teamtailor.js";
import { settings } from "../../../../../project/env/server.js";

const realFetch = globalThis.fetch;
const pageInterval = settings.syncStartIntervalMs;
before(() => (settings.syncStartIntervalMs = 0));
after(() => (settings.syncStartIntervalMs = pageInterval));
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const item = (id: string) => ({
  id,
  title: "Nurse",
  _jobposting: { jobLocation: { address: { addressLocality: "Sydney", addressCountry: "AU" } } },
});

describe("teamtailor fetchJobs", () => {
  it("doesn't follow a next_url to another host, port or scheme", async () => {
    for (const next of [
      "https://attacker.example/jobs.json",
      "https://acme.teamtailor.com@attacker.example/jobs.json",
      "https://acme.teamtailor.com:8443/jobs.json",
      "http://acme.teamtailor.com/jobs.json?page=2",
    ]) {
      const requested: string[] = [];
      globalThis.fetch = (async (url: string) => {
        requested.push(String(url));
        return json({ items: [item("1")], next_url: next });
      }) as typeof fetch;
      const res = await fetchJobs("acme", new Set());
      assert.equal(res.ok, false, next);
      assert.deepEqual(requested, ["https://acme.teamtailor.com/jobs.json"]);
    }
  });
});

describe("teamtailor next_url", () => {
  it("fails a feed whose next_url loops back, rather than reading it forever", async () => {
    let requests = 0;
    globalThis.fetch = (async () => {
      requests++;
      return json({ items: [item(String(requests))], next_url: `https://acme.teamtailor.com/jobs.json?page=${(requests % 3) + 1}` });
    }) as typeof fetch;
    assert.deepEqual(await fetchJobs("acme", new Set()), { ok: false, reason: "the feed's next_url loops" });
    assert.equal(requests, 4); // jobs.json, then pages 2, 3 and 1; page 2 again is caught
    assert.ok((await fetchJobs("acme")).ok); // discovery stops at the first page with an Australian job
    assert.equal(requests, 5);
  });
});
