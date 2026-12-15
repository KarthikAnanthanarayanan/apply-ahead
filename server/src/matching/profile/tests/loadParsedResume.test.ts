import assert from "node:assert/strict";
import { describe, it, after, before } from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { loadResumeStatus } from "../loadParsedResume.js";
import { PROFILE } from "./fakeResumeAndGemini.js";
import "../../../../../database/env.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const user = randomUUID();

// The user's newest upload, still parsing, uploaded this long ago.
const parsing = async (age: string) =>
  (
    await client.query<{ id: string }>(
      `insert into resumes (user_id, file_path, file_hash, uploaded_at, parse_status)
       values ($1, $2, $3, now() - $4::interval, 'parsing')
       on conflict (user_id) do update set uploaded_at = excluded.uploaded_at returning id`,
      [user, user, randomUUID(), age],
    )
  ).rows[0]!.id;

describe("loadResumeStatus", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
  });

  after(async () => {
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
  });

  it("says one parsing for over an hour failed, so the page stops waiting and asks for it again", async () => {
    const resumeId = await parsing("90 minutes");
    assert.deepEqual(await loadResumeStatus(user), { resumeId, status: "failed", profile: null });
  });

  it("says a resume uploaded a few minutes ago is still parsing", async () => {
    const resumeId = await parsing("10 minutes");
    assert.deepEqual(await loadResumeStatus(user), { resumeId, status: "parsing", profile: null });
  });

  it("returns Gemini's reading once it's parsed", async () => {
    const resumeId = await parsing("10 minutes");
    await client.query("update resumes set parse_status = 'ready', gemini_profile = $2 where user_id = $1", [user, PROFILE]);
    const { candidate_name: _, ...profile } = PROFILE; // the name is never kept
    assert.deepEqual(await loadResumeStatus(user), { resumeId, status: "ready", profile });
  });
});
