import assert from "node:assert/strict";
import { describe, it, after, before } from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { readJobFilters, isFirstPage, listFeed } from "../listFeed.js";
import "../../../../../database/env.js";

describe("readJobFilters", () => {
  it("passes no filter when the query has none", () => {
    const filters = readJobFilters({});
    assert.ok(filters.ok);
    assert.deepEqual(filters.args, { p_words: null, p_states: null, p_modes: null, p_types: null });
  });

  it("turns state codes into the full names jobs hold, and keys the same filters the same in any order", () => {
    const a = readJobFilters({ state: ["VIC", "NSW", "VIC"], mode: ["remote"], type: ["internship", "graduate"] });
    const b = readJobFilters({ state: ["NSW", "VIC"], mode: ["remote"], type: ["graduate", "internship"] });
    assert.ok(a.ok && b.ok);
    assert.deepEqual(a.args, {
      p_words: null,
      p_states: ["New South Wales", "Victoria"],
      p_modes: ["remote"],
      p_types: ["graduate", "internship"],
    });
    assert.equal(a.key, b.key);
  });

  it("refuses a state, mode or type it doesn't know", () => {
    for (const query of [{ state: ["Victoria"] }, { mode: ["office"] }, { type: ["fixed_term"] }]) {
      const filters = readJobFilters(query);
      assert.ok(!filters.ok);
    }
  });

  it("turns the keywords into one word-start pattern per distinct word, using the last q", () => {
    const filters = readJobFilters({ q: ["ignored", "React  react 100%_off c++"] });
    assert.ok(filters.ok);
    assert.deepEqual(filters.args.p_words, ["(^|\\W)react", "(^|\\W)100", "(^|\\W)off", "(^|\\W)c\\+\\+"]);
  });

  it("keys the same keywords the same", () => {
    const a = readJobFilters({ q: ["Nurse"] });
    const b = readJobFilters({ q: [" nurse "] });
    assert.ok(a.ok && b.ok);
    assert.equal(a.key, b.key);
  });

  it("refuses keywords over 300 characters", () => {
    const filters = readJobFilters({ q: ["x".repeat(301)] });
    assert.ok(!filters.ok);
    assert.match(filters.reason, /at most 300/);
  });

  it("never passes a wildcard through, since words split on them", () => {
    const filters = readJobFilters({ q: ["%_\\ a%b"] });
    assert.ok(filters.ok);
    assert.deepEqual(filters.args.p_words, ["(^|\\W)a", "(^|\\W)b"]);
  });

  it("splits on spaces and punctuation, keeping words like C#, C++, .NET and Node.js", () => {
    const filters = readJobFilters({ q: ["C#, C++ and .NET / Node.js — part-time!"] });
    assert.ok(filters.ok);
    assert.deepEqual(filters.args.p_words, [
      "(^|\\W)c#",
      "(^|\\W)c\\+\\+",
      "(^|\\W)and",
      "(^|\\W)net",
      "(^|\\W)node\\.js",
      "(^|\\W)part-time",
    ]);
  });

  it("keeps at most 8 distinct words", () => {
    const filters = readJobFilters({ q: ["a b c d e f g h i j a"] });
    assert.ok(filters.ok);
    assert.equal(filters.args.p_words!.length, 8);
  });
});

const { DATABASE_URL } = process.env;

describe("listFeed", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const run = randomUUID().slice(0, 8);
  const word = `feedtest${run}`; // in every test job's title, so ?q= finds only them
  const ids: string[] = [];

  before(async () => {
    await client.connect();
    const { rows: companies } = await client.query<{ id: string }>(
      `insert into companies (name, job_board, company_board_id, logo_path)
       values ($1, 'greenhouse', $2, 'c1.abc123.webp'), ($1, 'prosple', $3, null) returning id`,
      [`Acme ${run}`, `test-feed-greenhouse-${run}`, `test-feed-prosple-${run}`],
    );
    const [acme, prosple] = companies.map((company) => company.id);
    // Newest first by posting date.
    for (const [n, companyId, city, state, workMode, type, postedAt, pay] of [
      [1, acme, " Sydney ", "New South Wales", null, "internship", "2020-11-21", { min: 78_000, max: 85_000, unit: "year" }],
      [2, prosple, null, null, "remote", null, "2020-11-20", null],
      [3, acme, null, null, null, null, "2020-11-19", null],
      [4, acme, null, null, null, null, "2020-11-18", null],
    ] as const) {
      const { rows } = await client.query<{ id: string }>(
        `insert into jobs (company_id, company_name, board_job_id, title, city, state, apply_url, raw_data,
                           work_mode, employment_type, posted_at)
         values ($1, 'Acme', $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
        [
          companyId,
          `${word}-${n}`,
          `${word} Job ${n}`,
          city,
          state,
          `https://example.com/${n}`,
          { facts: pay ? { pay } : {} },
          workMode,
          type,
          postedAt,
        ],
      );
      ids.push(rows[0]!.id);
    }
  });

  after(async () => {
    await client.query("delete from companies where company_board_id like $1", [`test-feed-%-${run}`]);
    await client.end();
  });

  it("returns a page of jobs with where each is shown, its pay and logo, the total, and a cursor when more follow", async () => {
    const page = await listFeed({ q: [word], limit: ["2"] });
    assert.ok(page.ok);
    assert.equal(page.total, 4);
    const { logoUrl, isFresh: _, ...first } = page.jobs[0]!;
    assert.match(logoUrl!, /^https?:\/\/.+\/storage\/v1\/object\/public\/logos\/c1\.abc123\.webp$/);
    assert.deepEqual(first, {
      jobId: ids[0],
      title: `${word} Job 1`,
      company: "Acme",
      city: "Sydney",
      state: "New South Wales",
      location: "Sydney NSW",
      pay: "$78k–$85k",
      applyUrl: "https://example.com/1",
      workMode: null,
      employmentType: "internship",
      postedAt: "2020-11-21T00:00:00+00:00",
      listing: false,
    });
    const second = page.jobs[1]!;
    assert.deepEqual([second.location, second.pay, second.logoUrl, second.listing], ["Remote (Australia)", null, null, true]);
    assert.deepEqual(JSON.parse(Buffer.from(page.nextCursor!, "base64url").toString())[1], ids[1]);

    // On to the last page, which gives no cursor.
    const third = await listFeed({ q: [word], limit: ["1"], cursor: [page.nextCursor!] });
    assert.ok(third.ok);
    assert.deepEqual(
      third.jobs.map((job) => job.jobId),
      [ids[2]],
    );
    const last = await listFeed({ q: [word], limit: ["2"], cursor: [third.nextCursor!] });
    assert.ok(last.ok);
    assert.deepEqual(
      last.jobs.map((job) => job.jobId),
      [ids[3]],
    );
    assert.equal(last.nextCursor, null);
  });

  it("lists a user's More roles without counting them", async () => {
    const page = await listFeed({ q: [word] }, randomUUID());
    assert.ok(page.ok);
    assert.equal(page.jobs.length, 4);
    assert.equal(page.total, null);
  });

  for (const [query, reason] of [
    [{ limit: ["101"] }, /at most 100/],
    [{ limit: ["two"] }, /must be a number/],
    [{ cursor: ["nope"] }, /cursor isn't valid/],
    [{ cursor: [Buffer.from(JSON.stringify([1, "yesterday", randomUUID()])).toString("base64url")] }, /cursor isn't valid/],
    [
      { cursor: [Buffer.from(JSON.stringify(["2026-12-01T01:02:03Z", "2026-12-01T01:02:03Z", randomUUID()])).toString("base64url")] },
      /cursor isn't valid/,
    ],
    [{ cursor: [Buffer.from(JSON.stringify([0, "2026-12-01T01:02:03Z", randomUUID()])).toString("base64url")] }, /cursor isn't valid/],
    [{ q: ["x".repeat(301)] }, /at most 300/],
  ] as [Record<string, string[]>, RegExp][]) {
    it(`refuses ${JSON.stringify(query)}`, async () => {
      const page = await listFeed(query);
      assert.ok(!page.ok);
      assert.match(page.reason, reason);
    });
  }
});

describe("the feed's first page", () => {
  it("is a request with no keywords, no cursor and the default limit", () => {
    assert.equal(isFirstPage({}), true);
    assert.equal(isFirstPage({ limit: ["30"], q: ["  "] }), true);
    assert.equal(isFirstPage({ q: ["nurse"] }), false);
    assert.equal(isFirstPage({ cursor: ["abc"] }), false);
    assert.equal(isFirstPage({ limit: ["5"] }), false);
    assert.equal(isFirstPage({ sort: ["old"] }), false);
  });
});
