import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../env/server.js";
import pg from "pg";
import { type JobFilters, loadFeedRows } from "../../../../database/queries/jobBoards/feed/feed.js";
import { countMatchViews, loadMatchCards, loadMatchRows } from "../../../../database/queries/jobBoards/feed/matches.js";
import { areMatchesStale } from "../../../../database/queries/matching/profile/profiles.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const alice = randomUUID();
const bob = randomUUID();
const title = `test title ${alice}`;
const jobs: Record<string, string> = {};
let company: string;
const NO_FILTERS: JobFilters = { words: null, states: null, modes: null, types: null };

const list = (userId: string, limit: number, after: [number, string] | null = null) =>
  loadMatchRows({ userId, view: "yours", limit, after, filters: NO_FILTERS }, client);
// Alice's two jobs scoring 70, by job id, highest first.
const tied = () => [jobs.remote!, jobs.unknown!].sort().reverse();

// Alice's matches in a view, applied ones paged by date. name may be no view at all.
const appliedView = (name: string, limit = 10, after: [string, string] | null = null) =>
  loadMatchRows({ userId: alice, view: name as "applied", limit, after, filters: NO_FILTERS }, client);

// The job ids of Alice's matches in a view.
async function viewIds(name: string) {
  return (await appliedView(name)).map((r) => r.job_id);
}

// The test's jobs in the feed, leaving out those graded for userId.
async function feedIds(userId: string | null) {
  return (await loadFeedRows({ ...NO_FILTERS, words: [`(^|\\W)${title}`] }, 100000, null, userId, client)).map((r) => r.job_id).sort();
}

// Runs the match and feed queries against the database inside a transaction that is rolled back.
describe("matching SQL functions", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    await client.query("begin");
    for (const id of [alice, bob]) {
      await client.query("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@example.test`]);
      await client.query("insert into profiles (id) values ($1)", [id]);
    }
    company = (
      await client.query("insert into companies (name, job_board, company_board_id) values ('Acme', 'lever', $1) returning id", [
        `test-${alice}`,
      ])
    ).rows[0].id;
    for (const [key, state, workMode] of [
      ["inState", "Victoria", null],
      ["remote", null, "remote"],
      ["unknown", null, null],
      ["elsewhere", "Queensland", null],
    ] as const) {
      const id = randomUUID();
      jobs[key] = id;
      await client.query(
        `insert into jobs (id, company_id, company_name, board_job_id, title, state, work_mode)
         values ($1::uuid, $2, 'Acme', $1::text, $5, $3, $4)`,
        [id, company, state, workMode, title],
      );
    }
    // Alice: three matches, two with the same score; Bob: one.
    await client.query(
      `insert into job_matches (user_id, job_id, match_score) values ($1, $2, 90), ($1, $3, 70), ($1, $4, 70), ($5, $6, 99)`,
      [alice, jobs.inState, jobs.remote, jobs.unknown, bob, jobs.elsewhere],
    );
  });

  after(async () => {
    await client.query("rollback");
    await client.end();
  });

  it("lists only the user's matches, best score first, then by job id", async () => {
    assert.deepEqual(
      (await list(alice, 10)).map((r) => r.job_id),
      [jobs.inState, ...tied()],
    );
    assert.deepEqual(
      (await list(bob, 10)).map((r) => r.job_id),
      [jobs.elsewhere],
    );
  });

  it("pages from a row without repeating or skipping one, through tied scores", async () => {
    const [first] = await list(alice, 1);
    const [second] = await list(alice, 1, [first!.match_score!, first!.job_id]);
    const [third] = await list(alice, 1, [second!.match_score!, second!.job_id]);
    assert.deepEqual(
      [first, second, third].map((r) => r!.job_id),
      [jobs.inState, ...tied()],
    );
    assert.deepEqual(await list(alice, 1, [third!.match_score!, third!.job_id]), []);
  });

  it("splits matches into Yours and Applied, keeps applied ones out of Yours, and pages Applied by date", async () => {
    await client.query("savepoint views");
    try {
      await client.query("update job_matches set applied_at = $3 where user_id = $1 and job_id = $2", [alice, jobs.inState, "2026-12-01"]);
      await client.query("update job_matches set applied_at = $3 where user_id = $1 and job_id = $2", [alice, jobs.remote, "2026-12-02"]);
      assert.deepEqual(
        (await appliedView("yours")).map((r) => r.job_id),
        [jobs.unknown],
      );
      assert.deepEqual(
        (await appliedView("applied")).map((r) => r.job_id),
        [jobs.remote, jobs.inState],
      );
      const [first] = await appliedView("applied", 1);
      assert.deepEqual(
        (await appliedView("applied", 10, [first!.applied_at!, first!.job_id])).map((r) => r.job_id),
        [jobs.inState],
      );
      assert.deepEqual(await appliedView("anything else"), []);
    } finally {
      await client.query("rollback to savepoint views");
    }
  });

  it("leaves a row kept only for its feedback out of Yours, Applied and the counts, its job in More roles", async () => {
    await client.query("savepoint feedback");
    try {
      await client.query(
        "update job_matches set match_score = null, seen_count = 2, feedback_at = now() where user_id = $1 and job_id = $2",
        [alice, jobs.unknown],
      );
      assert.ok(!(await viewIds("yours")).includes(jobs.unknown!));
      assert.ok(!(await viewIds("applied")).includes(jobs.unknown!));
      const all = (await client.query<{ n: number }>("select count(*)::int as n from jobs")).rows[0]!.n;
      assert.deepEqual(await countMatchViews(alice, undefined, client), { yours: 2, more: all - 2, applied: 0 });
      const more = await loadFeedRows(NO_FILTERS, 100000, null, alice, client);
      assert.ok(
        more.some((row) => row.job_id === jobs.unknown),
        "its job is in More roles",
      );
      assert.deepEqual(await loadMatchCards(alice, [jobs.unknown!], client), []);
    } finally {
      await client.query("rollback to savepoint feedback");
    }
  });

  it("lists every graded match not applied to in Yours, whatever its score, and counts the feed's other jobs as More roles", async () => {
    await client.query("savepoint bands");
    try {
      await client.query("update job_matches set match_score = 12 where user_id = $1 and job_id = $2", [alice, jobs.unknown]);
      await client.query("update job_matches set applied_at = now() where user_id = $1 and job_id = $2", [alice, jobs.remote]);
      assert.deepEqual(await viewIds("yours"), [jobs.inState, jobs.unknown]);
      assert.deepEqual(await viewIds("more"), []);
      assert.deepEqual(await viewIds("applied"), [jobs.remote]);
      const others = (
        await client.query<{ n: number }>(
          "select count(*)::int as n from jobs j where j.id not in (select job_id from job_matches where user_id = $1)",
          [alice],
        )
      ).rows[0]!.n;
      assert.deepEqual(await countMatchViews(alice, undefined, client), { yours: 2, more: others, applied: 1 });
    } finally {
      await client.query("rollback to savepoint bands");
    }
  });

  it("leaves a user's graded jobs, applied ones included, out of the feed for their More roles", async () => {
    const all = Object.values(jobs).sort();
    assert.deepEqual(await feedIds(null), all);
    assert.deepEqual(await feedIds(alice), [jobs.elsewhere]);
    assert.deepEqual(
      await feedIds(bob),
      all.filter((id) => id !== jobs.elsewhere),
    );
  });

  it("lists every scored match, a score of 0 included", async () => {
    await client.query("savepoint zero");
    try {
      await client.query("update job_matches set match_score = 0 where user_id = $1 and job_id = $2", [alice, jobs.unknown]);
      const all = await list(alice, 10);
      assert.equal(all.length, 3);
      assert.equal(all.at(-1)!.job_id, jobs.unknown);
    } finally {
      await client.query("rollback to savepoint zero");
    }
  });
});

// The user's last run read the jobs this long after the newest job change or saved model.
function scoredAfterNewest(client: pg.Client, user: string, interval: string) {
  return client.query(
    `update profiles set scored_at = greatest(
       (select max(changed_at) from jobs), (select max(trained_at) from match_models), '-infinity') + $2::interval
     where id = $1`,
    [user, interval],
  );
}

// areMatchesStale against the database, inside a transaction that is rolled back.
describe("areMatchesStale", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();

  before(async () => {
    await client.connect();
    await client.query("begin");
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
  });

  after(async () => {
    await client.query("rollback");
    await client.end();
  });

  it("is false for a user without a confirmed profile", async () => {
    assert.equal(await areMatchesStale(user, client), false);
    assert.equal(await areMatchesStale(randomUUID(), client), false);
  });

  it("is true for a confirmed user never scored in full, or whose last full run failed", async () => {
    await client.query(
      "update profiles set level = 'mid', wanted_roles = '{Nurse}', role_summaries = '{NULL}', scored_at = null where id = $1",
      [user],
    );
    assert.equal(await areMatchesStale(user, client), true);
  });

  it("is false when nothing changed since their last run read the jobs, and true once a job did", async () => {
    await scoredAfterNewest(client, user, "1 second");
    assert.equal(await areMatchesStale(user, client), false);
    await scoredAfterNewest(client, user, "-1 second");
    assert.equal(await areMatchesStale(user, client), true);
  });

  it("is true once a newer match model is saved", async () => {
    await scoredAfterNewest(client, user, "1 second");
    await client.query(
      `insert into match_models (version, trained_at, starting_point)
       values ((select coalesce(max(version), 0) + 1 from match_models), now() + interval '1 hour', 0)`,
    );
    assert.equal(await areMatchesStale(user, client), true);
  });
});
