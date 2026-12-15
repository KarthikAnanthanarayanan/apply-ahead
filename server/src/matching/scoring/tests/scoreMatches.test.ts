import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import "../../../../../database/env.js";
import pg from "pg";
import { closeDatabasePool } from "../../../../../database/client.js";
import { scoreMatches } from "../scoreMatches.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const user = randomUUID();
const state = async () =>
  (
    await client.query<{ key: string | null; at: string | null; resumeMean: number | null; resumeSd: number | null }>(
      `select scored_key as key, to_json(scored_at) #>> '{}' as at, resume_mean as "resumeMean", resume_sd as "resumeSd"
       from profiles where id = $1`,
      [user],
    )
  ).rows[0]!;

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

  it("scores every job, and leaves its key, read time and averages for the incremental runs", async () => {
    await client.query("update profiles set wanted_roles = $2, role_summaries = $3 where id = $1", [
      user,
      ["Registered Nurse", " midwife ", "registered nurse"],
      [null, null, null],
    ]);
    const stats = (await scoreMatches(user))!;
    assert.equal(stats.best.length, 2, "the roles normalised, without repeats");
    const saved = await state();
    assert.equal(saved.at, stats.at);
    assert.deepEqual([saved.resumeMean, saved.resumeSd], [stats.resumeMean, stats.resumeSd]);
  });

  it("grades only the changed jobs on an incremental run with the last full run's key, and every job when anything changed", async () => {
    // A full run counts every job's ad; an incremental one counts none.
    const full = await state();
    assert.equal((await scoreMatches(user, true))!.ads, 0);
    assert.equal((await state()).key, full.key);

    await client.query("update profiles set wanted_roles = $2, role_summaries = $3 where id = $1", [user, ["Midwife"], [null]]);
    assert.ok((await scoreMatches(user, true))!.ads > 0);
    assert.notEqual((await state()).key, full.key, "a full run, its new key saved");
  });
});

describe("scoreMatches and Gemini", () => {
  it("imports no embedding or Gemini code", () => {
    const source = readFileSync(new URL("../scoreMatches.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /from "\.\.\/gemini\//);
  });
});
