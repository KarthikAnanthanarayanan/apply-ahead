import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import type { FetchedJob } from "../../clients/common/types.js";
import { fillDescriptions, australianJobRows, rowsToSave, type Company, type JobRow } from "../ingestJobs.js";
import { settings } from "../../../../env/server.js";

const NOW = Date.parse("2027-11-29T00:00:00Z");

function job(overrides: Partial<FetchedJob>): FetchedJob {
  return {
    boardJobId: "1",
    title: "Registered Nurse",
    city: null,
    state: null,
    country: "Australia",
    applyUrl: "https://jobs.example.com/1",
    raw: {},
    updatedAt: null,
    metadata: { workMode: null, employmentType: null, postedAt: null },
    ...overrides,
  };
}

describe("australianJobRows", () => {
  it("saves the job's metadata, keeping a posting date stored earlier when the board no longer gives one, else when first stored", () => {
    const metadata = { workMode: "hybrid" as const, employmentType: "graduate" as const, postedAt: null };
    const rows = australianJobRows(
      "company",
      [job({ boardJobId: "1", city: "Sydney", metadata }), job({ boardJobId: "2", city: "Perth", metadata })],
      NOW,
      new Map([["1", { postedAt: "2027-11-20T00:00:00.000Z" }]]) as never,
    );
    assert.deepEqual(
      rows.map((row) => [row.board_job_id, row.work_mode, row.employment_type, row.posted_at]),
      [
        ["1", "hybrid", "graduate", "2027-11-20T00:00:00.000Z"],
        ["2", "hybrid", "graduate", "2027-11-29T00:00:00.000Z"], // no date from the board: dated when first stored
      ],
    );
  });

  it("dates jobs by the day, so one company's jobs from one sync don't fill the first page", () => {
    const metadata = { workMode: null, employmentType: null, postedAt: "2027-11-28T03:04:05.678Z" };
    const rows = australianJobRows("company", [job({ metadata }), job({ boardJobId: "2" })], NOW + 61_000_000);
    assert.deepEqual(
      rows.map((row) => row.posted_at),
      ["2027-11-28T00:00:00.000Z", "2027-11-30T00:00:00.000Z"],
    );
  });

  it("uses the Sydney day, in and out of daylight saving, and keeps a day already saved", () => {
    const dayOf = (postedAt: string) =>
      australianJobRows("company", [job({ metadata: { workMode: null, employmentType: null, postedAt } })], NOW)[0]!.posted_at.slice(0, 10);
    assert.equal(dayOf("2027-01-14T12:59:00Z"), "2027-01-14");
    assert.equal(dayOf("2027-01-14T13:00:00Z"), "2027-01-15");
    assert.equal(dayOf("2027-07-14T13:59:00Z"), "2027-07-14");
    assert.equal(dayOf("2027-07-14T14:00:00Z"), "2027-07-15");
    assert.equal(dayOf("2027-01-15T00:00:00Z"), "2027-01-15");
    assert.equal(dayOf("2027-07-15T00:00:00Z"), "2027-07-15");
  });

  it("drops a job outside Australia or with no link to apply through", () => {
    const rows = australianJobRows(
      "company",
      [
        job({ boardJobId: "1", city: "Sydney" }),
        job({ boardJobId: "2", city: "Auckland", country: null }),
        job({ boardJobId: "3", city: "Perth", applyUrl: null }),
        job({ boardJobId: "4", city: "Hobart", applyUrl: "mailto:jobs@example.com" }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1"],
    );
  });

  it("keeps a stored date over the board's later updated date, so the job doesn't move while it's listed", () => {
    const day = 24 * 60 * 60 * 1000;
    const rows = australianJobRows(
      "company",
      [job({ boardJobId: "1", city: "Sydney", updatedAt: new Date(NOW - day).toISOString() })],
      NOW,
      new Map([["1", { postedAt: new Date(NOW - 30 * day).toISOString() }]]) as never,
    );
    assert.deepEqual(
      rows.map((row) => [row.board_job_id, row.posted_at]),
      [["1", new Date(NOW - 30 * day).toISOString()]],
    );
  });

  it("keeps every listed job however old the board dates it", () => {
    const day = 24 * 60 * 60 * 1000;
    const rows = australianJobRows(
      "company",
      [
        job({ boardJobId: "1", city: "Laverton", updatedAt: new Date(NOW - 20 * day).toISOString() }),
        job({ boardJobId: "2", city: "Laverton", title: "Other", updatedAt: new Date(NOW - 21 * day).toISOString() }),
        job({ boardJobId: "3", city: "Laverton", title: "Ancient", updatedAt: new Date(NOW - 400 * day).toISOString() }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1", "2", "3"],
    );
    assert.equal(rows[2]!.posted_at, new Date(NOW - 400 * day).toISOString());
  });

  it("keeps the stored description of a job whose listing has none", () => {
    // Workday and BambooHR descriptions are fetched from each job's own page, so the nightly listing mustn't wipe them.
    const rows = australianJobRows(
      "company",
      [
        job({ boardJobId: "1", city: "Sydney", raw: { title: "Nurse" } }),
        job({ boardJobId: "2", city: "Perth", raw: { title: "Nurse", description: "<p>fresh</p>" } }),
        job({ boardJobId: "3", city: "Hobart", raw: { title: "Nurse" } }),
      ],
      NOW,
      new Map([
        ["1", { description: "<p>stored</p>" }],
        ["2", { description: "<p>stale</p>" }],
      ]) as never,
    );
    assert.deepEqual(
      rows.map((row) => row.raw),
      [{ title: "Nurse", description: "<p>stored</p>" }, { title: "Nurse", description: "<p>fresh</p>" }, { title: "Nurse" }],
    );
  });
});

function twoRows() {
  return australianJobRows("company", [job({ boardJobId: "1", city: "Sydney" }), job({ boardJobId: "2", city: "Perth" })], NOW);
}

describe("rowsToSave", () => {
  it("saves new jobs, and skips the ones saved unchanged last time", () => {
    const first = rowsToSave(twoRows(), new Map());
    assert.deepEqual(
      first.map((r) => r.board_job_id),
      ["1", "2"],
    );
    const stored = new Map(first.map((r) => [r.board_job_id, { contentHash: r.content_hash! }]));
    assert.deepEqual(rowsToSave(twoRows(), stored as never), []);
  });

  it("saves a job when anything about it changed", () => {
    const first = rowsToSave(twoRows(), new Map());
    const stored = new Map(first.map((r) => [r.board_job_id, { contentHash: r.content_hash! }]));
    const next = twoRows();
    next[1]!.raw = { description: "edited" };
    assert.deepEqual(
      rowsToSave(next, stored as never).map((r) => r.board_job_id),
      ["2"],
    );
  });
});

function rowsOf(n: number) {
  return Array.from({ length: n }, (_, i) => ({ board_job_id: `/job/j${i}`, raw: {} }) as unknown as JobRow);
}

describe("fillDescriptions", () => {
  const company = { id: "c1", job_board: "workday", company_board_id: "acme.wd3/careers", name: "Acme" } as Company;
  const realFetch = globalThis.fetch;
  const saved = [settings.syncStartIntervalMs, settings.boardRequestRetries];
  before(() => {
    [settings.syncStartIntervalMs, settings.boardRequestRetries] = [0, 0];
  });
  after(() => {
    [settings.syncStartIntervalMs, settings.boardRequestRetries] = saved as [number, number];
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("stops for the night once a host refuses five in a row, leaving the rest for the next night", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(String(url).split("/").at(-1)!);
      return new Response("", { status: 429 });
    }) as typeof fetch;
    await fillDescriptions(company, "workday", rowsOf(20));
    assert.deepEqual(asked, ["j0", "j1", "j2", "j3", "j4"]);
  });

  it("stops for the night once five in a row time out, so one company doesn't hold up its board", async () => {
    let asked = 0;
    globalThis.fetch = (async () => {
      asked++;
      throw new DOMException("timed out", "TimeoutError");
    }) as typeof fetch;
    await fillDescriptions(company, "workday", rowsOf(20));
    assert.equal(asked, 5);
  });

  it("keeps going past refusals that aren't in a row", async () => {
    const rows = rowsOf(8);
    let n = 0;
    globalThis.fetch = (async () =>
      ++n % 5 === 0
        ? Response.json({ jobPostingInfo: { jobDescription: "<p>Ad</p>" } })
        : new Response("", { status: 503 })) as typeof fetch;
    await fillDescriptions(company, "workday", rows);
    assert.equal(n, 8);
    assert.deepEqual(
      rows.map((r) => r.raw.description ?? null),
      [null, null, null, null, "<p>Ad</p>", null, null, null],
    );
  });

  it("drops a job whose page says it's overseas, unless it's also in an Australian city", async () => {
    const rows = rowsOf(4);
    const pages = [
      { country: { descriptor: "United States of America" }, additionalLocations: ["DE VICTORIA MEDICAL PARK 151"] },
      { country: { descriptor: "Australia" } },
      { country: { descriptor: "New Zealand" }, additionalLocations: ["Sydney NSW"] },
      {},
    ];
    globalThis.fetch = (async (url: string) => Response.json({ jobPostingInfo: pages[Number(String(url).at(-1))] })) as typeof fetch;
    await fillDescriptions(company, "workday", rows);
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["/job/j1", "/job/j2", "/job/j3"],
    );
  });
});
