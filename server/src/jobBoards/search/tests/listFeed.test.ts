import assert from "node:assert/strict";
import { describe, it, after, before } from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { readJobFilters, listFeed } from "../listFeed.js";
import "../../../../../database/env.js";

describe("readJobFilters", () => {
  it("passes no filter when the query has none", () => {
    const filters = readJobFilters({});
    assert.ok(filters.ok);
    assert.deepEqual(filters.args, { p_words: null, p_states: null, p_modes: null, p_types: null });
  });

  it("turns state codes into the full names jobs hold", () => {
    const filters = readJobFilters({ state: ["VIC", "NSW"], mode: ["remote"], type: ["internship", "graduate"] });
    assert.ok(filters.ok);
    assert.deepEqual(filters.args, {
      p_words: null,
      p_states: ["Victoria", "New South Wales"],
      p_modes: ["remote"],
      p_types: ["internship", "graduate"],
    });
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

  it("reads keywords without case or surrounding spaces", () => {
    const filters = readJobFilters({ q: [" Nurse "] });
    assert.ok(filters.ok);
    assert.deepEqual(filters.args.p_words, ["(^|\\W)nurse"]);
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
      `insert into companies (name, job_board, company_board_id)
       values ($1, 'greenhouse', $2), ($1, 'prosple', $3) returning id`,
      [`Acme ${run}`, `test-feed-greenhouse-${run}`, `test-feed-prosple-${run}`],
    );
    const [acme, prosple] = companies.map((company) => company.id);
    // Newest first by posting date.
    for (const [n, companyId, city, state, workMode, type, postedAt, pay] of [
      [1, acme, " Sydney ", "New South Wales", null, "internship", "2020-11-21", "$78,000 - $85,000 + super"],
      [2, prosple, null, null, "remote", null, "2020-11-20", null],
      [3, acme, null, null, null, null, "2020-11-19", null],
      [4, acme, null, null, null, null, "2020-11-18", null],
    ] as const) {
      const { rows } = await client.query<{ id: string }>(
        `insert into jobs (company_id, company_name, board_job_id, title, city, state, apply_url, raw_data,
                           work_mode, employment_type, posted_at, pay)
         values ($1, 'Acme', $2, $3, $4, $5, $6, '{}', $7, $8, $9, $10) returning id`,
        [companyId, `${word}-${n}`, `${word} Job ${n}`, city, state, `https://example.com/${n}`, workMode, type, postedAt, pay],
      );
      ids.push(rows[0]!.id);
    }
  });

  after(async () => {
    await client.query("delete from companies where company_board_id like $1", [`test-feed-%-${run}`]);
    await client.end();
  });

  it("returns a page of jobs with where each is shown, its pay, the total, and a cursor when more follow", async () => {
    const page = await listFeed({ q: [word], limit: ["2"] });
    assert.ok(page.ok);
    assert.equal(page.total, 4);
    const { isFresh: _, ...first } = page.jobs[0]!;
    assert.deepEqual(first, {
      jobId: ids[0],
      title: `${word} Job 1`,
      company: "Acme",
      city: "Sydney",
      state: "New South Wales",
      location: "Sydney NSW",
      pay: "$78,000 - $85,000 + super",
      applyUrl: "https://example.com/1",
      workMode: null,
      employmentType: "internship",
      postedAt: "2020-11-21T00:00:00+00:00",
      listing: false,
    });
    const second = page.jobs[1]!;
    assert.deepEqual([second.location, second.pay, second.listing], ["Remote (Australia)", null, true]);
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
    [{ limit: ["101"] }, /<=100/],
    [{ limit: ["two"] }, /expected number/],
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
