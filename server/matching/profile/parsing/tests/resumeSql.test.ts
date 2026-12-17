import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../../env/server.js";
import pg from "pg";
import { supabase } from "../../../../../database/client.js";
import {
  deleteResumeFile,
  downloadResumeFile,
  markResumeFailed,
  replaceResume,
  saveParsedProfile,
  uploadResumeFile,
} from "../../../../../database/queries/matching/profile/parsing/resumes.js";
import type { ResumeProfile } from "../../helpers/profileSchemas.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const users: string[] = [];
const PROFILE: ResumeProfile = {
  level: "mid",
  years_experience: null,
  suggested_roles: [],
  skills: [],
  experience: [],
  education: [],
  projects: [],
  contact: {},
  achievements: [],
  certifications: [],
};

const newUser = async () => {
  const user = randomUUID();
  users.push(user);
  await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
  await client.query("insert into profiles (id) values ($1)", [user]);
  return user;
};
const rows = async (user: string) =>
  (await client.query("select id, file_hash, parse_status, gemini_profile, parses_today from resumes where user_id = $1", [user])).rows;

// The resume queries against the database and Storage, each test with a user of its own, deleted after with their files.
describe("resume SQL", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(() => client.connect());

  after(async () => {
    await supabase.storage.from("resumes").remove(users);
    await client.query("delete from auth.users where id = any($1::uuid[])", [users]);
    await client.end();
  });

  it("keeps one row a user: a new upload replaces it, parsing, without the parse before it", async () => {
    const user = await newUser();
    const first = await replaceResume(user, "a", 5);
    await client.query(`update resumes set parse_status = 'ready', gemini_profile = '{"level": "mid"}' where user_id = $1`, [user]);
    const second = await replaceResume(user, "b", 5);
    assert.equal(second?.id, first?.id);
    assert.deepEqual(
      (await rows(user)).map((r) => [r.file_hash, r.parse_status, r.gemini_profile, r.parses_today]),
      [["b", "parsing", null, 2]],
    );
  });

  it("refuses a parse past the day's limit, changing nothing, and starts a new day 24 hours after the first", async () => {
    const user = await newUser();
    for (const hash of ["a", "b", "c", "d", "e"]) assert.ok(await replaceResume(user, hash, 5));
    assert.equal(await replaceResume(user, "f", 5), null, "a sixth");
    assert.deepEqual(
      (await rows(user)).map((r) => [r.file_hash, r.parses_today]),
      [["e", 5]],
    );
    await client.query("update resumes set parse_window_started_at = now() - interval '25 hours' where user_id = $1", [user]);
    assert.equal((await replaceResume(user, "f", 5))?.file_hash, "f");
    assert.deepEqual(
      (await rows(user)).map((r) => r.parses_today),
      [1],
    );
  });

  it("replaces the row once each for two uploads at once", async () => {
    const user = await newUser();
    const [first, second] = await Promise.all([replaceResume(user, "a", 5), replaceResume(user, "b", 5)]);
    assert.equal(first?.id, second?.id);
    assert.deepEqual(
      (await rows(user)).map((r) => r.parses_today),
      [2],
    );
  });

  it("saves a parse, or marks it failed, only for the upload it read", async () => {
    const user = await newUser();
    await replaceResume(user, "a", 5);
    await replaceResume(user, "b", 5);
    assert.equal(await saveParsedProfile(user, "a", { ...PROFILE, level: "entry" }), false, "a was replaced");
    await markResumeFailed(user, "a");
    assert.deepEqual(
      (await rows(user)).map((r) => r.parse_status),
      ["parsing"],
    );
    assert.equal(await saveParsedProfile(user, "b", PROFILE), true);
    assert.deepEqual(
      (await rows(user)).map((r) => [r.parse_status, r.gemini_profile]),
      [["ready", PROFILE]],
    );
  });

  it("keeps a file an upload still parsing uses, and deletes it once that parse is over, keeping the row", async () => {
    const user = await newUser();
    await replaceResume(user, "a", 5);
    await uploadResumeFile(user, new Uint8Array(Buffer.from("%PDF-1.7")), "application/pdf");
    await deleteResumeFile(user);
    assert.ok(await downloadResumeFile(user));
    await client.query("update resumes set parse_status = 'ready' where user_id = $1", [user]);
    await deleteResumeFile(user);
    assert.equal(await downloadResumeFile(user), null);
    assert.deepEqual(
      (await rows(user)).map((r) => r.parse_status),
      ["ready"],
    );
  });
});
