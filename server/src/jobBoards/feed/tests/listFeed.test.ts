import assert from "node:assert/strict";
import { describe, it, after, before } from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { listFeed } from "../listFeed.js";
import { readJobFilters } from "../shared.js";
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
      "insert into companies (name, job_board, company_board_id) values ($1, 'greenhouse', $2) returning id",
      [`Acme ${run}`, `test-feed-${run}`],
    );
    // One more than a page, newest first by posting date: the first in Sydney with its pay, the second remote.
    for (let n = 1; n <= 31; n++) {
      const [city, state, workMode, type, pay] =
        n === 1
          ? [" Sydney ", "New South Wales", null, "internship", "$78,000 - $85,000 + super"]
          : [null, null, n === 2 ? "remote" : null, null, null];
      const postedAt = new Date(Date.UTC(2020, 10, 21) - (n - 1) * 3_600_000).toISOString();
      const { rows } = await client.query<{ id: string }>(
        `insert into jobs (company_id, company_name, board_job_id, title, city, state, apply_url, raw_data,
                           work_mode, employment_type, posted_at, pay)
         values ($1, 'Acme', $2, $3, $4, $5, $6, '{}', $7, $8, $9, $10) returning id`,
        [companies[0]!.id, `${word}-${n}`, `${word} Job ${n}`, city, state, `https://example.com/${n}`, workMode, type, postedAt, pay],
      );
      ids.push(rows[0]!.id);
    }
  });

  after(async () => {
    await client.query("delete from companies where company_board_id = $1", [`test-feed-${run}`]);
    await client.end();
  });

  it("returns a page of 30 jobs with where each is shown, its pay, the total, and a cursor when more follow", async () => {
    const page = await listFeed({ q: [word] }, null);
    assert.ok(page.ok && "total" in page);
    assert.equal(page.total, 31);
    assert.deepEqual(page.jobs[0], {
      jobId: ids[0],
      title: `${word} Job 1`,
      company: "Acme",
      location: "Sydney NSW",
      pay: "$78,000 - $85,000 + super",
      applyUrl: "https://example.com/1",
      workMode: null,
      employmentType: "internship",
      postedAt: "2020-11-21T00:00:00+00:00",
    });
    assert.deepEqual([page.jobs[1]!.location, page.jobs[1]!.pay], ["Remote (Australia)", null]);
    assert.deepEqual(
      page.jobs.map((job) => job.jobId),
      ids.slice(0, 30),
    );

    // On to the last page, which gives no cursor.
    const last = await listFeed({ q: [word], cursor: [page.nextCursor!] }, null);
    assert.ok(last.ok);
    assert.deepEqual(
      last.jobs.map((job) => job.jobId),
      [ids[30]],
    );
    assert.equal(last.nextCursor, null);
  });

  it("lists a user's More roles with every tab's counts for the words", async () => {
    const page = await listFeed({ q: [word] }, randomUUID());
    assert.ok(page.ok && "counts" in page);
    assert.equal(page.jobs.length, 30);
    assert.deepEqual(page.counts, { yours: 0, more: 31, applied: 0 });
  });

  for (const [query, reason] of [
    [{ cursor: ["nope"] }, /cursor isn't valid/],
    [{ cursor: [Buffer.from(JSON.stringify([1, "yesterday", randomUUID()])).toString("base64url")] }, /cursor isn't valid/],
    [
      { cursor: [Buffer.from(JSON.stringify(["2026-12-01T01:02:03Z", "2026-12-01T01:02:03Z", randomUUID()])).toString("base64url")] },
      /cursor isn't valid/,
    ],
    [{ cursor: [Buffer.from(JSON.stringify([0, "2026-12-01T01:02:03Z", randomUUID()])).toString("base64url")] }, /cursor isn't valid/],
    [{ q: ["x".repeat(301)] }, /<=300/],
  ] as [Record<string, string[]>, RegExp][]) {
    it(`refuses ${JSON.stringify(query)}`, async () => {
      const page = await listFeed(query, null);
      assert.ok(!page.ok);
      assert.match(page.reason, reason);
    });
  }
});
