import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import "../../../../env/server.js";
import pg from "pg";
import { useDatabaseForTests } from "../../../../database/client.js";
import { type JobFilters, countFeed, loadFeedRows } from "../../../../database/queries/jobBoards/feed/feed.js";
import { loadAppliedRows } from "../../../../database/queries/jobBoards/feed/apply.js";
import { countMatchViews, loadYoursRows } from "../../../../database/queries/jobBoards/feed/matches.js";
import { readJobFilters } from "../shared.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const tag = randomUUID();
const company = `Acme ${tag}`;
const agency = `Pearl Recruitment ${tag}`; // a recruitment agency: its jobs are shown like anyone's
const user = randomUUID();
const jobs: Record<string, string> = {};

const feed = async (filters: JobFilters, limit = 10) => (await loadFeedRows(filters, limit, null, null)).map((r) => r.job_id);
const count = (filters: JobFilters) => countFeed(filters);
const matches = (view: "yours" | "applied", filters: JobFilters = {}) =>
  (view === "yours" ? loadYoursRows : loadAppliedRows)(filters, 10, null, user);
const list = async (filters: JobFilters) => (await matches("yours", filters)).map((r) => r.job_id);

const agencyCard = (rows: { job_id: string; company: string | null }[]) => rows.find((r) => r.job_id === jobs.agencyGrad);

async function viewCounts(filters: JobFilters) {
  const { yours, applied } = await countMatchViews(user, filters);
  return { yours, applied };
}

describe("job search SQL functions", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    await client.query("begin");
    const companyId = (
      await client.query("insert into companies (name, job_board, company_board_id) values ($1, 'lever', $2) returning id", [
        company,
        `test-${tag}`,
      ])
    ).rows[0].id;
    for (const [key, title, state, workMode, updated] of [
      ["welder", `Welder ${tag}`, "Victoria", null, "2026-11-05"],
      ["grad", `Graduate Welder ${tag}`, "Queensland", null, "2026-11-04"],
      ["loose", `Loose Welder ${tag}`, "Victoria", null, "2026-11-03"],
      ["remote", `React Developer ${tag}`, null, "remote", "2026-11-02"],
      ["part", `Part-time React Tutor ${tag}`, "Victoria", null, "2026-11-01"],
    ] as const) {
      const id = randomUUID();
      jobs[key] = id;
      await client.query(
        `insert into jobs (id, company_id, company_name, board_job_id, title, state, work_mode, posted_at)
         values ($1::uuid, $2, $3, $1::text, $4, $5, $6, $7)`,
        [id, companyId, company, title, state, workMode, updated],
      );
    }
    const agencyId = (
      await client.query("insert into companies (name, job_board, company_board_id) values ($1, 'jobadder', $2) returning id", [
        agency,
        `agency-${tag}`,
      ])
    ).rows[0].id;
    for (const [key, companyId, title, ago] of [
      ["freshGrad", null, `Graduate Analyst ${tag}`, "1 hour"],
      ["freshGrad2", null, `Junior Analyst ${tag}`, "2 hours"],
      ["agencyGrad", agencyId, `Graduate Recruiter ${tag}`, "90 minutes"],
    ] as const) {
      const id = randomUUID();
      jobs[key] = id;
      await client.query(
        `insert into jobs (id, company_id, company_name, board_job_id, title, posted_at)
         values ($1::uuid, coalesce($2::uuid, (select company_id from jobs where id = $5::uuid)), $3, $1::text, $4, now() - $6::interval)`,
        [id, companyId, companyId ? agency : company, title, jobs.welder, ago],
      );
    }
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
    await client.query("insert into job_matches (user_id, job_id, match_score) values ($1, $2, 90), ($1, $3, 80), ($1, $4, 70)", [
      user,
      jobs.welder,
      jobs.remote,
      jobs.part,
    ]);
  });

  after(async () => {
    await client.query("rollback");
    await client.end();
  });

  beforeEach(() => useDatabaseForTests(client));
  afterEach(() => useDatabaseForTests(null));

  it("lists matching jobs newest posted first, and pages without repeats", async () => {
    const all = [jobs.freshGrad, jobs.agencyGrad, jobs.freshGrad2, jobs.welder, jobs.grad, jobs.loose, jobs.remote, jobs.part];
    assert.deepEqual(await feed({ words: [`(^|\\W)${tag}`] }), all);
    const paged: string[] = [];
    let cursor: [string, string] | null = null;
    for (let page = 0; page < 4; page++) {
      const result = await loadFeedRows({ words: [`(^|\\W)${tag}`] }, 2, cursor, null);
      paged.push(...result.map((r) => r.job_id));
      if (result.length === 0) break;
      cursor = [result.at(-1)!.posted_at, result.at(-1)!.job_id];
    }
    assert.deepEqual(paged, all);
    assert.equal(await count({ words: [`(^|\\W)${tag}`] }), 8);
  });

  it("shows a recruitment agency's job in every feed, the visitor's included, under the name it's attributed to", async () => {
    const words = [`(^|\\W)${tag}`];
    // The visitor feed, and its count, found by the agency's name as well as the title.
    assert.equal(agencyCard(await loadFeedRows({ words: words }, 10, null, null))?.company, agency);
    assert.equal(await count({ words: ["(^|\\W)pearl recruitment", `(^|\\W)${tag}`] }), 1);
    // A signed-in user's More roles: the jobs not graded for them.
    assert.equal(agencyCard(await loadFeedRows({ words: words }, 10, null, user))?.company, agency);
    await client.query("savepoint agency");
    try {
      // Yours, then Applied, once it's matched.
      await client.query("insert into job_matches (user_id, job_id, match_score) values ($1, $2, 85)", [user, jobs.agencyGrad]);
      assert.equal(agencyCard(await matches("yours"))?.company, agency);
      await client.query("update job_matches set applied_at = now() where user_id = $1 and job_id = $2", [user, jobs.agencyGrad]);
      assert.equal(agencyCard(await matches("applied"))?.company, agency);
    } finally {
      await client.query("rollback to savepoint agency");
    }
  });

  it("pages through the whole unfiltered feed in posting order without repeats", async () => {
    const rows = (await loadFeedRows({}, 60, null, null)).map((r) => r.job_id);
    const paged: string[] = [];
    let cursor: [string, string] | null = null;
    for (let page = 0; page < 4; page++) {
      const result = await loadFeedRows({}, 15, cursor, null);
      paged.push(...result.map((r) => r.job_id));
      cursor = [result.at(-1)!.posted_at, result.at(-1)!.job_id];
    }
    assert.deepEqual(paged, rows);
  });

  it("needs every word in the title, company name or location", async () => {
    assert.deepEqual(await feed({ words: ["(^|\\W)react", `(^|\\W)${tag}`] }), [jobs.remote, jobs.part]);
    assert.deepEqual(await feed({ words: ["(^|\\W)acme", "(^|\\W)welder", `(^|\\W)${tag}`] }), [jobs.welder, jobs.grad, jobs.loose]);
    // A word matches from the start of a word only: "elder" isn't in "Welder".
    assert.deepEqual(await feed({ words: ["(^|\\W)weld", `(^|\\W)${tag}`] }), [jobs.welder, jobs.grad, jobs.loose]);
    assert.deepEqual(await feed({ words: ["(^|\\W)elder", `(^|\\W)${tag}`] }), []);
    assert.equal(await count({ words: ["(^|\\W)tutor", `(^|\\W)${tag}`] }), 1);
    await client.query("update jobs set city = 'Sydney', state = 'New South Wales' where id = $1", [jobs.freshGrad]);
    for (const q of [`analyst sydney ${tag}`, `analyst nsw ${tag}`]) {
      assert.deepEqual(await feed(readJobFilters({ q: [q] })), [jobs.freshGrad]);
      assert.equal(await count(readJobFilters({ q: [q] })), 1);
    }
    assert.deepEqual(await feed(readJobFilters({ q: [`welder sydney ${tag}`] })), []);
  });

  it("filters a user's matches the same way, best score first", async () => {
    assert.deepEqual(await list({}), [jobs.welder, jobs.remote, jobs.part]);
    assert.deepEqual(await list({ words: ["(^|\\W)react"] }), [jobs.remote, jobs.part]);
  });

  it("filters by state, work mode and employment type: any value within one, every one across them, remote in every state", async () => {
    await client.query("update jobs set employment_type = 'internship' where id = any($1::uuid[])", [[jobs.loose, jobs.remote]]);
    const words = [`(^|\\W)${tag}`];
    assert.deepEqual(await feed({ words: words, states: ["Victoria"] }), [jobs.welder, jobs.loose, jobs.remote, jobs.part]);
    assert.deepEqual(await feed({ words: words, states: ["Queensland", "Tasmania"] }), [jobs.grad, jobs.remote]);
    assert.deepEqual(await feed({ words: words, states: ["Victoria"], types: ["internship"] }), [jobs.loose, jobs.remote]);
    assert.deepEqual(await feed({ words: words, modes: ["remote"], types: ["internship", "graduate"] }), [jobs.remote]);
    assert.equal(await count({ words: words, states: ["Queensland"] }), 2);
    assert.deepEqual(await list({ states: ["Queensland"] }), [jobs.remote]);
    assert.deepEqual(await viewCounts({ types: ["internship"] }), { yours: 1, applied: 0 });
    assert.deepEqual(await viewCounts({ states: ["Victoria"] }), { yours: 3, applied: 0 });
  });

  it("counts every tab with the search words as well as the filters", async () => {
    const words = [`(^|\\W)${tag}`];
    assert.deepEqual(await countMatchViews(user, { words: words }), { yours: 3, more: 5, applied: 0 });
    assert.deepEqual(await viewCounts({ words: ["(^|\\W)react"], states: ["Victoria"] }), { yours: 2, applied: 0 });
    assert.deepEqual(await viewCounts({ words: ["(^|\\W)welder"] }), { yours: 1, applied: 0 });
  });

  it("finds interns and internships for intern, not internal", async () => {
    await client.query("update jobs set title = 'Internal Welder' where id = $1", [jobs.loose]);
    await client.query("update jobs set title = 'Welder Intern' where id = $1", [jobs.grad]);
    await client.query("update jobs set title = 'Welding Internship' where id = $1", [jobs.welder]);
    const intern = readJobFilters({ q: ["intern"] }).words!;
    assert.deepEqual(await feed({ words: [...intern, `(^|\\W)${tag}`] }), [jobs.welder, jobs.grad]);
  });
});
