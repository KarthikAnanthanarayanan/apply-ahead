import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../../database/env.js";
import pg from "pg";
import { closeDatabasePool } from "../../../../../database/client.js";
import type { scoreAndSave } from "../../../../../database/queries/matching.js";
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
    const stats = (await scoreMatches(user)) as Awaited<ReturnType<typeof scoreAndSave>>;
    assert.equal(await scoredAt(), stats.at);
  });
});
