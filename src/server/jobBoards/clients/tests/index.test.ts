import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { JobBoard } from "../common/types.js";
import { fetchJobs } from "../index.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("fetchJobs", () => {
  it("fails a board whose fetcher throws, rather than throwing out of the sync or discovery run", async () => {
    // Something no fetcher expects: a response that throws as it's read.
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      text: async () => "",
      headers: {
        get: () => {
          throw new Error("unreadable headers");
        },
      },
    })) as unknown as typeof fetch;
    assert.deepEqual(await fetchJobs("greenhouse", "acme"), { ok: false, reason: "the fetcher failed: unreadable headers" });
  });
});

describe("a Greenhouse job's place", () => {
  it("is its office only when its location names no place", async () => {
    const offices = [{ name: "Sydney, Australia", location: "Sydney, New South Wales, Australia" }];
    const names = ["Hybrid", "Distributed; Hybrid", "London", "Remote"];
    globalThis.fetch = (async () =>
      Response.json({ jobs: names.map((name, id) => ({ id: id + 1, title: "Engineer", location: { name }, offices })) })) as typeof fetch;
    const res = await fetchJobs("greenhouse", "acme");
    assert.deepEqual(res.ok && res.jobs.map((job) => job.city), ["Sydney", "Sydney", null, null]);
  });
});

const BOARDS: [JobBoard, string][] = [
  ["greenhouse", "acme"],
  ["lever", "acme"],
  ["ashby", "acme"],
  ["workday", "acme.wd3/careers"],
  ["workable", "acme"],
  ["teamtailor", "acme"],
  ["bamboohr", "acme"],
  ["smartrecruiters", "acme"],
  ["rippling", "acme"],
  ["jobadder", "acme"],
];

describe("every board's listing request", () => {
  it("is tried again after a 429, so one rate-limited response doesn't lose the company for the night", { timeout: 30_000 }, async () => {
    const asked = new Map<string, number>();
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const key = url.origin + url.pathname;
      asked.set(key, (asked.get(key) ?? 0) + 1);
      if (asked.get(key) === 1) return new Response("slow down", { status: 429 });
      return new Response("not a board", { status: 404 });
    }) as typeof fetch;
    const results = await Promise.all(BOARDS.map(([board, id]) => fetchJobs(board, id).then((res) => [board, res] as const)));
    for (const [board, res] of results) {
      assert.equal(res.ok, false);
      assert.match(res.ok ? "" : res.reason, /not found/, `${board} gave up after the 429`);
    }
  });
});
