import assert from "node:assert/strict";
import { describe, it, after, before } from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { listApplied } from "../appliedFeed.js";
import { listFeed } from "../listFeed.js";
import { listYours } from "../matchFeed.js";
import { readJobFilters, toMatch } from "../shared.js";
import "../../../../env/server.js";

describe("readJobFilters", () => {
  it("passes no filter when the query has none", () => {
    const filters = readJobFilters({});
    assert.deepEqual(filters, {});
  });

  it("turns state codes into the full names jobs hold", () => {
    const filters = readJobFilters({ state: ["VIC", "NSW"], mode: ["remote"], type: ["internship", "graduate"] });
    assert.deepEqual(filters, {
      states: ["Victoria", "New South Wales"],
      modes: ["remote"],
      types: ["internship", "graduate"],
    });
  });

  it("leaves out a state, mode or type it doesn't know", () => {
    assert.deepEqual(readJobFilters({ state: ["Victoria", "VIC"], mode: ["office"], type: ["fixed_term", "casual"] }), {
      states: ["Victoria"],
      types: ["casual"],
    });
  });

  it("turns the keywords into one word-start pattern per distinct word, using the last q", () => {
    const filters = readJobFilters({ q: ["ignored", "React  react 100%_off c++"] });
    assert.deepEqual(filters.words, ["(^|\\W)react", "(^|\\W)100", "(^|\\W)off", "(^|\\W)c\\+\\+"]);
  });

  it("reads intern as intern, interns and internship only, not internal", () => {
    const [pattern] = readJobFilters({ q: ["Intern"] }).words!;
    const found = ["Intern", "Summer Interns", "Internship 2027", "Internal Auditor", "International Tax", "Internist"];
    assert.deepEqual(
      found.filter((title) => new RegExp(pattern!, "i").test(title)),
      ["Intern", "Summer Interns", "Internship 2027"],
    );
    assert.deepEqual(readJobFilters({ q: ["internal"] }).words, ["(^|\\W)internal"]);
  });

  it("cuts the keywords to 300 characters", () => {
    const filters = readJobFilters({ q: ["x".repeat(301)] });
    assert.deepEqual(filters.words, [`(^|\\W)${"x".repeat(300)}`]);
  });

  it("reads keywords without case or surrounding spaces", () => {
    const filters = readJobFilters({ q: [" Nurse "] });
    assert.deepEqual(filters.words, ["(^|\\W)nurse"]);
  });

  it("never passes a wildcard through, since words split on them", () => {
    const filters = readJobFilters({ q: ["%_\\ a%b"] });
    assert.deepEqual(filters.words, ["(^|\\W)a", "(^|\\W)b"]);
  });

  it("splits on spaces and punctuation, keeping words like C#, C++, .NET and Node.js", () => {
    const filters = readJobFilters({ q: ["C#, C++ and .NET / Node.js — part-time!"] });
    assert.deepEqual(filters.words, ["(^|\\W)c#", "(^|\\W)c\\+\\+", "(^|\\W)and", "(^|\\W)net", "(^|\\W)node\\.js", "(^|\\W)part-time"]);
  });

  it("keeps at most 8 distinct words", () => {
    const filters = readJobFilters({ q: ["a b c d e f g h i j a"] });
    assert.equal(filters.words!.length, 8);
  });
});

describe("toMatch", () => {
  const row = { job_id: "j", title: "Nurse", company: "Acme", apply_url: null, work_mode: null, employment_type: null };
  const at = { posted_at: "2027-11-28T00:00:00+00:00", pay: null, match_score: 90, applied_at: null, tailored_in: null };

  it("returns camelCase fields", () => {
    assert.deepEqual(Object.keys(toMatch({ ...row, ...at, city: "Sydney", state: "New South Wales" })).sort(), [
      "appliedAt",
      "applyUrl",
      "company",
      "employmentType",
      "jobId",
      "location",
      "matchScore",
      "pay",
      "postedAt",
      "tailoredIn",
      "title",
      "workMode",
    ]);
  });

  it("gives each match one location to show, null when the job has none", () => {
    const places = [
      ["Cairns", "Queensland"],
      [null, null],
      [" ", ""],
    ];
    assert.deepEqual(
      places.map(([city, state]) => toMatch({ ...row, ...at, city, state }).location),
      ["Cairns QLD", null, null],
    );
  });
});

const { DATABASE_URL } = process.env;

describe("listFeed, listYours and listApplied", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const run = randomUUID().slice(0, 8);
  const word = `feedtest${run}`; // in every test job's title, so ?q= finds only them
  const ids: string[] = [];
  const scorer = randomUUID(); // every test job in Yours, ids[0] best
  const applier = randomUUID(); // every test job in Applied, ids[0] most recently applied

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
        `insert into jobs (company_id, company_name, board_job_id, title, city, state, apply_url,
                           work_mode, employment_type, posted_at, pay)
         values ($1, 'Acme', $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
        [companies[0]!.id, `${word}-${n}`, `${word} Job ${n}`, city, state, `https://example.com/${n}`, workMode, type, postedAt, pay],
      );
      ids.push(rows[0]!.id);
    }
    for (const user of [scorer, applier]) {
      await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
      await client.query("insert into profiles (id) values ($1)", [user]);
    }
    for (const [n, id] of ids.entries()) {
      const appliedAt = new Date(Date.UTC(2027, 11, 1) - n * 60_000).toISOString();
      await client.query("insert into job_matches (user_id, job_id, match_score) values ($1, $2, $3)", [scorer, id, 99 - n]);
      await client.query("insert into job_matches (user_id, job_id, match_score, applied_at) values ($1, $2, 50, $3)", [
        applier,
        id,
        appliedAt,
      ]);
    }
  });

  after(async () => {
    await client.query("delete from auth.users where id = any ($1::uuid[])", [[scorer, applier]]); // cascades to their matches
    await client.query("delete from companies where company_board_id = $1", [`test-feed-${run}`]);
    await client.end();
  });

  it("returns a page of 30 jobs with where each is shown, its pay, the total, and a cursor when more follow", async () => {
    const page = await listFeed(null, { q: [word] });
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
      tailoredIn: null,
    });
    assert.deepEqual([page.jobs[1]!.location, page.jobs[1]!.pay], ["Remote (Australia)", null]);
    assert.deepEqual(
      page.jobs.map((job) => job.jobId),
      ids.slice(0, 30),
    );

    // On to the last page, which gives no cursor.
    const last = await listFeed(null, { q: [word], cursor: [page.nextCursor!] });
    assert.ok(last.ok);
    assert.deepEqual(
      last.jobs.map((job) => job.jobId),
      [ids[30]],
    );
    assert.equal(last.nextCursor, null);
  });

  it("lists a user's More roles with every tab's counts for the words", async () => {
    const page = await listFeed(randomUUID(), { q: [word] });
    assert.ok(page.ok && "counts" in page);
    assert.equal(page.jobs.length, 30);
    assert.deepEqual(page.counts, { yours: 0, more: 31, applied: 0 });
  });

  for (const [query, reason] of [
    [{ cursor: ["nope"] }, /cursor isn't valid/],
    [{ cursor: [Buffer.from(JSON.stringify(["0000-01-01T00:00:00Z", randomUUID()])).toString("base64url")] }, /cursor isn't valid/],
    [{ cursor: [Buffer.from(JSON.stringify([1, "yesterday", randomUUID()])).toString("base64url")] }, /cursor isn't valid/],
    [
      { cursor: [Buffer.from(JSON.stringify(["2027-12-01T01:02:03Z", "2027-12-01T01:02:03Z", randomUUID()])).toString("base64url")] },
      /cursor isn't valid/,
    ],
    [{ cursor: [Buffer.from(JSON.stringify([0, "2027-12-01T01:02:03Z", randomUUID()])).toString("base64url")] }, /cursor isn't valid/],
  ] as [Record<string, string[]>, RegExp][]) {
    it(`refuses ${JSON.stringify(query)}`, async () => {
      const page = await listFeed(null, query);
      assert.ok(!page.ok);
      assert.match(page.reason, reason);
    });
  }

  it("lists Yours best score first and Applied most recently applied first, 30 a page, each with every tab's counts", async () => {
    for (const [list, user, counts] of [
      [listYours, scorer, { yours: 31, more: 0, applied: 0 }],
      [listApplied, applier, { yours: 0, more: 0, applied: 31 }],
    ] as const) {
      const first = await list(user, { q: [word] });
      assert.ok(first.ok);
      assert.deepEqual(
        first.matches.map((match) => match.jobId),
        ids.slice(0, 30),
      );
      assert.deepEqual(first.counts, counts);
      const second = await list(user, { q: [word], cursor: [first.nextCursor!] });
      assert.ok(second.ok);
      assert.deepEqual(
        second.matches.map((match) => match.jobId),
        [ids[30]],
      );
      assert.equal(second.nextCursor, null);
    }
  });
});
