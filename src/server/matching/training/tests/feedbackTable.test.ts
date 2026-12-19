import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../env/server.js";
import pg from "pg";
import { clearApplied, jobNotFound, setApplied } from "../../../../database/queries/jobBoards/feed/apply.js";
import { deleteFeedbackBefore, recordJobsSeen } from "../../../../database/queries/matching/training/feedback.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const user = randomUUID();
let jobs: string[] = []; // in their Yours order: jobs[0] is first
const rows = async () =>
  (
    await client.query<{ job_id: string; best_pos: number | null; seen_count: number; outcome: number }>(
      `select job_id, best_pos, seen_count, (applied_at is not null)::int as outcome
       from job_matches where user_id = $1 and feedback_at is not null`,
      [user],
    )
  ).rows;
const rowOf = async (jobId: string) => (await rows()).find((row) => row.job_id === jobId);

// Against the database (job_matches' feedback, migrations 0105 and 0107), through the API's own calls: a user committed with 25
// matches on open jobs, deleted after (their feedback goes with them). outcome is read as retraining reads it.
describe("job_matches' feedback", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id, level) values ($1, 'mid')", [user]);
    // Its own jobs: another test file running alongside may delete the jobs it made.
    const { rows: companies } = await client.query<{ id: string }>(
      "insert into companies (name, job_board, company_board_id) values ('Acme', 'greenhouse', $1) returning id",
      [`test-feedback-${user}`],
    );
    jobs = (
      await client.query<{ id: string }>(
        "insert into jobs (company_id, board_job_id, title) select $1, n::text, 'Job ' || n from generate_series(1, 25) n returning id",
        [companies[0]!.id],
      )
    ).rows.map((row) => row.id);
    await client.query(
      `insert into job_matches (user_id, job_id, match_score)
       select $1, job, 99 - n::int from unnest($2::uuid[]) with ordinality as t (job, n)`,
      [user, jobs],
    );
  });

  after(async () => {
    await client.query("delete from auth.users where id = $1", [user]);
    await client.query("delete from companies where company_board_id = $1", [`test-feedback-${user}`]);
    await client.end();
  });

  it("keeps one row per user and job however many times it's seen, at its best place, only in the top 20", async () => {
    await recordJobsSeen(user, jobs); // the 5 below the top 20 aren't recorded
    await client.query("update job_matches set match_score = 50 where user_id = $1 and job_id = $2", [user, jobs[2]]); // drops to last
    await recordJobsSeen(user, jobs.slice(0, 5)); // jobs[2] is 25th now, so not recorded
    await recordJobsSeen(user, [jobs[0]!]);
    const all = await rows();
    assert.equal(all.length, 20);
    assert.deepEqual(await rowOf(jobs[0]!), { job_id: jobs[0], best_pos: 1, seen_count: 3, outcome: 0 });
    assert.deepEqual(await rowOf(jobs[2]!), { job_id: jobs[2], best_pos: 3, seen_count: 1, outcome: 0 }); // its best place
    assert.equal(await rowOf(jobs[22]!), undefined);
  });

  it("locks the jobs in one order, so batches sent together wait for each other instead of deadlocking", async () => {
    const batch = jobs.slice(0, 20).sort().reverse(); // the last by id first
    const other = new pg.Client({ connectionString: DATABASE_URL });
    await other.connect();
    try {
      const touch = (jobId: string) =>
        other.query("update job_matches set feedback_at = now() where user_id = $1 and job_id = $2", [user, jobId]);
      await other.query("begin");
      await touch(batch.at(-1)!); // the first by id: the batch has to wait here, holding none of the others
      const recorded = recordJobsSeen(user, batch);
      await new Promise((resolve) => setTimeout(resolve, 300));
      for (const jobId of batch) await touch(jobId);
      await other.query("commit");
      await recorded;
    } finally {
      await other.end();
    }
  });

  it("records an Apply as feedback at its place in Yours, and an Undo keeps the row as feedback, not applied", async () => {
    const job = jobs[21]!; // 22nd, never seen
    await setApplied(user, job);
    assert.deepEqual(await rowOf(job), { job_id: job, best_pos: 21, seen_count: 0, outcome: 1 }); // its place now: jobs[2] moved below it
    await clearApplied(user, job);
    assert.deepEqual(await rowOf(job), { job_id: job, best_pos: 21, seen_count: 0, outcome: 0 });
    await assert.rejects(setApplied(user, randomUUID()), jobNotFound); // no such job: nothing
    assert.equal((await rows()).length, 21);
  });

  it("forgets feedback not updated since a time: a match keeps its row, one held only for feedback goes", async () => {
    await client.query("update job_matches set feedback_at = now() - interval '91 days' where user_id = $1 and job_id = any ($2)", [
      user,
      jobs.slice(0, 3),
    ]);
    await client.query("update job_matches set match_score = null where user_id = $1 and job_id = $2", [user, jobs[0]]);
    await deleteFeedbackBefore(new Date(Date.now() - 90 * 24 * 60 * 60_000).toISOString());
    assert.equal((await rows()).length, 18);
    const left = await client.query("select job_id, seen_count, best_pos from job_matches where user_id = $1 and job_id = any ($2)", [
      user,
      jobs.slice(0, 3),
    ]);
    assert.deepEqual(left.rows.map((row) => row.job_id).sort(), jobs.slice(1, 3).sort(), "the unscored row went, the matches stayed");
    assert.ok(left.rows.every((row) => row.seen_count === 0 && row.best_pos === null));
  });

  it("can't be read or written from the browser", async () => {
    const { rows: grants } = await client.query(
      `select grantee, privilege_type from information_schema.role_table_grants
       where table_name = 'job_matches' and grantee in ('anon', 'authenticated')`,
    );
    assert.deepEqual(grants, []);
    const { rows: rls } = await client.query("select relrowsecurity from pg_class where relname = 'job_matches'");
    assert.equal(rls[0].relrowsecurity, true);
  });
});
