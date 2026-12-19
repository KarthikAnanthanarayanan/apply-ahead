import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../env/server.js";
import pg from "pg";
import { clearApplied, jobNotFound, setApplied } from "../../../../database/queries/jobBoards/feed/apply.js";
import { countFeed } from "../../../../database/queries/jobBoards/feed/feed.js";
import { countMatchViews } from "../../../../database/queries/jobBoards/feed/matches.js";
import { deleteCompaniesWithFetchFailures } from "../../../../database/queries/jobBoards/companies.js";
import { deleteCompanyJobsById } from "../../../../database/queries/jobBoards/ingest/jobs.js";
import { recordTailored } from "../../../../database/queries/tailor/tailor.js";

const { DATABASE_URL } = process.env;

// A user's Yours and Applied counts.
async function views(id: string) {
  const { yours, applied } = await countMatchViews(id, { words: null, states: null, modes: null, types: null });
  return { yours, applied };
}

// Runs the real queries through Supabase, so it can't sit in a rolled-back transaction: the throwaway user it makes
// (with their profile and matches) is deleted afterwards whatever happens.
describe("applied history", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  const other = randomUUID();
  let jobs: string[] = [];

  before(async () => {
    await client.connect();
    jobs = (await client.query<{ id: string }>("select id from jobs where summary_embedding is not null order by id limit 3")).rows.map(
      (r) => r.id,
    );
    for (const id of [user, other]) {
      await client.query("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@example.test`]);
      await client.query("insert into profiles (id) values ($1)", [id]);
    }
    await client.query(
      `insert into job_matches (user_id, job_id, match_score, applied_at) values
       ($1, $2, 90, now()), ($1, $3, 80, null), ($1, $4, 70, null), ($5, $3, 60, null)`,
      [user, jobs[0], jobs[1], jobs[2], other],
    );
  });

  after(async () => {
    await client.query("delete from auth.users where id = any($1)", [[user, other]]);
    await client.end();
  });

  it("counts each user's Yours and Applied apart", async () => {
    assert.deepEqual(await views(user), { yours: 2, applied: 1 });
    assert.deepEqual(await views(other), { yours: 1, applied: 0 });
  });

  it("marks and unmarks only the user's own match", async () => {
    await setApplied(other, jobs[1]!);
    assert.deepEqual(await views(other), { yours: 0, applied: 1 });
    await clearApplied(other, jobs[1]!);
    assert.deepEqual(await views(other), { yours: 1, applied: 0 });
    const mine = await client.query("select applied_at from job_matches where user_id = $1 and job_id = $2", [user, jobs[0]]);
    assert.notEqual(mine.rows[0].applied_at, null);
  });

  it("saves a job the user has no match for to Applied without a score, and moving it back takes it out of Applied", async () => {
    await setApplied(other, jobs[0]!);
    const saved = await client.query("select match_score from job_matches where user_id = $1 and job_id = $2", [other, jobs[0]]);
    assert.equal(saved.rows[0].match_score, null);
    assert.deepEqual(await views(other), { yours: 1, applied: 1 });
    await clearApplied(other, jobs[0]!);
    assert.deepEqual(await views(other), { yours: 1, applied: 0 });
  });

  it("doesn't save or clear a job that doesn't exist", async () => {
    await assert.rejects(setApplied(other, randomUUID()), jobNotFound);
    await assert.rejects(clearApplied(other, randomUUID()), jobNotFound);
  });

  it("keeps a closed job for those who applied to it, only in their Applied, also when its company goes", async () => {
    const board = `test-closed-${user}`;
    const company = await client.query(
      "insert into companies (name, job_board, company_board_id) values ('Test', 'ashby', $1) returning id",
      [board],
    );
    const companyId: string = company.rows[0].id;
    const left = async () =>
      (await client.query("select board_job_id, apply_url from jobs where company_id = $1 order by board_job_id", [companyId])).rows;
    try {
      const added = await client.query<{ id: string }>(
        `insert into jobs (company_id, board_job_id, title, apply_url)
         select $1, n, $2, 'https://example.com' from unnest('{1,2,3}'::text[]) n returning id`,
        [companyId, board],
      );
      const filters = { words: [board], states: null, modes: null, types: null };
      await setApplied(other, added.rows[0]!.id);
      assert.deepEqual(await countMatchViews(other, filters), { yours: 0, more: 2, applied: 1 });

      await deleteCompanyJobsById(companyId, ["1", "2"]);
      assert.deepEqual(await left(), [
        { board_job_id: "1", apply_url: "" },
        { board_job_id: "3", apply_url: "https://example.com" },
      ]);
      assert.deepEqual(await countMatchViews(other, filters), { yours: 0, more: 1, applied: 1 });
      assert.equal(await countFeed(filters), 1);

      await client.query("update companies set fetch_failures = 32000 where id = $1", [companyId]);
      await deleteCompaniesWithFetchFailures(32_000);
      assert.deepEqual(await left(), [{ board_job_id: "1", apply_url: "" }]);

      await clearApplied(other, added.rows[0]!.id);
      await deleteCompaniesWithFetchFailures(32_000);
      assert.equal((await client.query("select 1 from companies where id = $1", [companyId])).rowCount, 0);
    } finally {
      await client.query("delete from companies where id = $1", [companyId]);
    }
  });

  it("treats a job that closes while it's being saved as one that doesn't exist", async () => {
    const company = await client.query(
      "insert into companies (name, job_board, company_board_id) values ('Test', 'ashby', $1) returning id",
      [`test-applied-${user}`],
    );
    try {
      const job = await client.query<{ id: string }>(
        "insert into jobs (company_id, board_job_id, title) values ($1, '1', 'Test job') returning id",
        [company.rows[0].id],
      );
      await client.query("begin");
      await client.query("delete from jobs where id = $1", [job.rows[0]!.id]);
      const saves = Promise.allSettled([setApplied(other, job.rows[0]!.id), recordTailored(other, job.rows[0]!.id, "claude")]);
      await new Promise((resolve) => setTimeout(resolve, 300)); // both now wait for the delete
      await client.query("commit");
      assert.deepEqual(await saves, [
        { status: "rejected", reason: jobNotFound },
        { status: "fulfilled", value: undefined },
      ]);
    } finally {
      await client.query("rollback");
      await client.query("delete from companies where id = $1", [company.rows[0].id]);
    }
  });
});
