import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import pg from "pg";
import "../../../../../../database/env.js";
import { supabase } from "../../../../../../database/client.js";
import { downloadResumeFile } from "../../../../../../database/queries/resumes.js";
import type { ParseResumeData } from "../parseResume.js";
import { uploadResume } from "../uploadResume.js";

const { DATABASE_URL } = process.env;
const PDF = new Uint8Array(Buffer.from("%PDF-1.7\nresume"));
const PDF_HASH = createHash("sha256").update(PDF).digest("hex");

const client = new pg.Client({ connectionString: DATABASE_URL });
const users: string[] = [];
const realFetch = globalThis.fetch;

const newUser = async () => {
  const user = randomUUID();
  users.push(user);
  await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
  await client.query("insert into profiles (id) values ($1)", [user]);
  return user;
};
// A resume of the user's, uploaded age ago.
const stored = async (user: string, status: string, hash = PDF_HASH, age = "1 hour") =>
  (
    await client.query<{ id: string }>(
      `insert into resumes (user_id, file_path, file_hash, uploaded_at, parse_status)
       values ($1, $2, $3, now() - $4::interval, $5) returning id`,
      [user, user, hash, age, status],
    )
  ).rows[0]!.id;
const rows = async (user: string) => {
  const sql = "select id, parse_status from resumes where user_id = $1";
  return (await client.query<{ id: string; parse_status: string }>(sql, [user])).rows;
};
const isStored = async (path: string) => (await downloadResumeFile(path)) !== null;
const queuer = () => {
  const queued: ParseResumeData[] = [];
  return { queued, queueParse: async (data: ParseResumeData) => void queued.push(data) };
};

// Against the database and Storage, each test with a user of its own, deleted after with their files.
describe("uploadResume", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(() => client.connect());
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  after(async () => {
    await supabase.storage.from("resumes").remove(users);
    await client.query("delete from auth.users where id = any($1::uuid[])", [users]);
    await client.end();
  });

  describe("of the file already uploaded", () => {
    it("answers ready for it parsed, without parsing or storing it again", async () => {
      const user = await newUser();
      const id = await stored(user, "ready");
      const result = await uploadResume(async () => assert.fail("nothing is queued"), user, PDF);
      assert.deepEqual(result, { ok: true, resumeId: id, status: "ready" });
      assert.equal(await isStored(user), false);
    });

    it("answers parsing for it still parsing, without queueing it again", async () => {
      const user = await newUser();
      const id = await stored(user, "parsing", PDF_HASH, "10 minutes");
      const result = await uploadResume(async () => assert.fail("nothing is queued"), user, PDF);
      assert.deepEqual(result, { ok: true, resumeId: id, status: "parsing" });
    });

    it("parses it again, as a re-parse, when it failed or its parse was lost over an hour ago", async () => {
      for (const [status, age] of [
        ["failed", "1 hour"],
        ["parsing", "2 hours"],
      ] as const) {
        const user = await newUser();
        const id = await stored(user, status, PDF_HASH, age);
        const { queued, queueParse } = queuer();
        const result = await uploadResume(queueParse, user, PDF);
        assert.deepEqual(result, { ok: true, resumeId: id, status: "parsing" });
        // A re-parse: its Gemini request waits behind first uploads.
        assert.deepEqual(queued, [{ userId: user, reparse: true }]);
        assert.deepEqual(await rows(user), [{ id, parse_status: "parsing" }]);
        assert.ok(await isStored(user));
      }
    });
  });

  describe("of a new file", () => {
    it("stores a first upload under the user's id and queues its parse", async () => {
      const user = await newUser();
      const { queued, queueParse } = queuer();
      const result = await uploadResume(queueParse, user, PDF);
      assert.equal(result.ok && result.status, "parsing");
      assert.deepEqual(queued, [{ userId: user }]);
      assert.ok(await isStored(user));
    });

    it("replaces the user's one row, parsing", async () => {
      const user = await newUser();
      const id = await stored(user, "ready", "another file");
      const { queued, queueParse } = queuer();
      const result = await uploadResume(queueParse, user, PDF);
      assert.deepEqual(result, { ok: true, resumeId: id, status: "parsing" });
      assert.deepEqual(queued, [{ userId: user }]);
      assert.deepEqual(await rows(user), [{ id, parse_status: "parsing" }]);
    });

    it("marks it failed when the file can't be stored", async () => {
      const user = await newUser();
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input instanceof Request ? input.url : input).includes("/storage/v1/object/resumes/")
          ? Response.json({ statusCode: "500", error: "Internal", message: "storage is down" }, { status: 500 })
          : realFetch(input, init)) as typeof fetch;
      const log = console.log;
      console.log = () => {};
      try {
        await assert.rejects(
          uploadResume(async () => assert.fail("nothing is queued"), user, PDF),
          /storage is down/,
        );
      } finally {
        console.log = log;
      }
      assert.deepEqual(
        (await rows(user)).map((r) => r.parse_status),
        ["failed"],
      );
    });
  });
});
