import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../env/server.js";
import pg from "pg";
import { closeDatabasePool } from "../../../../database/client.js";
import { scoreJobs } from "../matchingSql.js";
import { scoreMatches } from "../scoreMatches.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const user = randomUUID();
const scoredAt = async () =>
  (await client.query<{ at: string | null }>("select to_json(scored_at) #>> '{}' as at from profiles where id = $1", [user])).rows[0]!.at;

// Against the local database: a user committed for it, scored against every open job there, and deleted after with
// their matches.
describe("scoreMatches", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    // A profile embedding, so a full run counts the ads it's compared with.
    await client.query(
      "insert into profiles (id, level, wanted_roles, role_summaries, profile_embedding, profile_hash) values ($1, 'entry', '{}', '{}', $2, 'h')",
      [user, `[1${",0".repeat(767)}]`],
    );
  });

  after(async () => {
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
    await closeDatabasePool();
  });

  it("scores nothing without a confirmed profile", async () => {
    assert.equal(await scoreMatches(randomUUID()), null);
    assert.equal(await scoreMatches(user), null, "a profile without roles");
    await client.query("update profiles set wanted_roles = '{Nurse}', role_summaries = '{NULL}', profile_hash = null where id = $1", [
      user,
    ]);
    assert.equal(await scoreMatches(user), null, "nothing embedded: no role summary, no profile embedding");
    await client.query("update profiles set wanted_roles = '{}', role_summaries = '{}', profile_hash = 'h' where id = $1", [user]);
  });

  it("scores every job, and saves when the run read them", async () => {
    await client.query("update profiles set wanted_roles = $2, role_summaries = $3 where id = $1", [user, ["Registered Nurse"], [null]]);
    const at = await scoreMatches(user);
    assert.equal(new Date((await scoredAt())!).toISOString(), at);
  });

  it("scores again when a job closes while it runs, instead of failing", async () => {
    const company = await client.query<{ id: string }>(
      "insert into companies (name, job_board, company_board_id) values ('Test', 'ashby', $1) returning id",
      [`test-closing-${user}`],
    );
    const other = new pg.Client({ connectionString: DATABASE_URL });
    await other.connect();
    const vector = `[1${",0".repeat(127)}]`;
    let scored: Promise<unknown> = Promise.resolve();
    try {
      await client.query("insert into role_summaries (summary, embedding) values ($1, $2)", [user, vector]);
      await client.query("update profiles set role_summaries = array[$1] where id = $1::uuid", [user]);
      await client.query(
        `insert into jobs (company_id, board_job_id, title, clean_title, apply_url)
         values ($1, '1', 'Registered Nurse', 'registered nurse', 'https://example.com')`,
        [company.rows[0]!.id],
      );
      await client.query("update jobs set summary_embedding = $2 where company_id = $1", [company.rows[0]!.id, vector]);
      await other.query("begin");
      await other.query("delete from jobs where company_id = $1", [company.rows[0]!.id]);
      scored = scoreMatches(user).catch((err: Error) => err);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      await other.query("commit");
      assert.equal(typeof (await scored), "string");
    } finally {
      await other.end();
      await client.query("delete from companies where id = $1", [company.rows[0]!.id]);
      await client.query("delete from role_summaries where summary = $1", [user]);
    }
  });

  it("leaves them to be scored again when they save another profile while it runs", async () => {
    await client.query("update profiles set wanted_roles = '{Nurse}', role_summaries = '{NULL}', level = 'entry' where id = $1", [user]);
    const other = new pg.Client({ connectionString: DATABASE_URL });
    await other.connect();
    let scored: Promise<unknown> = Promise.resolve();
    try {
      await other.query("begin");
      await other.query("select 1 from profiles where id = $1 for update", [user]);
      scored = scoreMatches(user).catch((err: Error) => err);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await other.query("update profiles set wanted_roles = '{Electrician}' where id = $1", [user]);
      await other.query("commit");
      assert.equal(typeof (await scored), "string");
      assert.equal(await scoredAt(), null);
    } finally {
      await other.end();
      await scored;
    }
  });

  it("scores again after a deadlock with the nightly sync, once, and passes on any other error", async () => {
    let runs = 0;
    const failing = (code: string) => async () => {
      if (++runs === 1) throw Object.assign(new Error("failed"), { code });
      return { rows: [] } as never;
    };
    assert.equal(typeof (await scoreJobs([], failing("40P01"))), "string");
    assert.equal(runs, 2);
    runs = 0;
    await assert.rejects(scoreJobs([], failing("42601")));
    assert.equal(runs, 1);
  });

  it("locks the matches in one order, so a run that meets other writes waits for them instead of deadlocking", async () => {
    const { rows } = await client.query<{ job_id: string }>("select job_id from job_matches where user_id = $1 order by job_id", [user]);
    const other = new pg.Client({ connectionString: DATABASE_URL });
    await other.connect();
    const touch = (jobIds: string[]) =>
      other.query("update job_matches set seen_count = 0 where user_id = $1 and job_id = any ($2)", [user, jobIds]);
    let scored: Promise<unknown> = Promise.resolve();
    try {
      await other.query("begin");
      await touch([rows[0]!.job_id]);
      scored = scoreMatches(user).catch((err: Error) => err);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      await touch(rows.map((row) => row.job_id));
      await other.query("commit");
    } finally {
      await other.end();
    }
    assert.equal(typeof (await scored), "string");
  });
});
