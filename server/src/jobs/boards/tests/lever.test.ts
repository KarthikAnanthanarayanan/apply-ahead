import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fetchJobs } from "../lever.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const posting = (id: number) => ({ id: String(id), text: "Nurse", country: "AU", categories: { location: "Sydney" } });

describe("lever fetchJobs", () => {
  it("reads the whole board in one request, with no page size", async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(url);
      return json(Array.from({ length: 250 }, (_, i) => posting(i)));
    }) as typeof fetch;
    const res = await fetchJobs("acme");
    assert.ok(res.ok);
    assert.equal(res.jobs.length, 250);
    assert.deepEqual(requested, ["https://api.lever.co/v0/postings/acme?mode=json"]);
  });

  it("reads an EU board from Lever's EU instance", async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(url);
      if (url.startsWith("https://api.eu.lever.co/v0/postings/innogames?"))
        return json([{ ...posting(1), hostedUrl: "https://jobs.eu.lever.co/innogames/1" }]);
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const res = await fetchJobs("eu/innogames");
    assert.ok(res.ok);
    assert.deepEqual(
      res.jobs.map((j) => j.boardJobId),
      ["1"],
    );
    assert.ok(
      requested.every((url) => new URL(url).hostname.includes(".eu.")),
      requested.join(", "),
    );
  });
});
