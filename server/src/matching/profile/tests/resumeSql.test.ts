import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../../database/env.js";
import pg from "pg";
import { supabase } from "../../../../../database/client.js";
import { type ResumeRow, addResume, deleteOlderResumes, uploadResumeFile } from "../../../../../database/queries/resumes.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const users: string[] = [];

const newUser = async () => {
  const user = randomUUID();
  users.push(user);
  await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
  await client.query("insert into profiles (id) values ($1)", [user]);
  return user;
};
const add = (user: string, hash: string, limit = 5) => addResume(user, `${user}/${hash}.pdf`, hash, limit);
const rows = async (user: string) =>
  (await client.query("select file_hash, parse_status, gemini_profile from resumes where user_id = $1 order by file_hash", [user])).rows;

// The resume queries against the database and Storage, each test with a user of its own, deleted after with their files.
describe("resume SQL", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(() => client.connect());

  after(async () => {
    for (const user of users) {
      const { data } = await supabase.storage.from("resumes").list(user);
      if (data?.length) await supabase.storage.from("resumes").remove(data.map((file) => `${user}/${file.name}`));
    }
    await client.query("delete from auth.users where id = any($1::uuid[])", [users]);
    await client.end();
  });

  it("counts the uploads of the last 24 hours, each a row, against the day's limit", async () => {
    const user = await newUser();
    await add(user, "old");
    await client.query("update resumes set uploaded_at = now() - interval '25 hours' where user_id = $1 and file_hash = 'old'", [user]);
    for (const hash of ["a", "b", "c", "d"]) assert.equal((await add(user, hash))?.added, true);
    // Uploaded again, a file that didn't fail returns its row, whatever the count.
    assert.deepEqual([(await add(user, "a"))?.added, (await add(user, "a"))?.row.file_path], [false, `${user}/a.pdf`]);
    assert.equal((await add(user, "e"))?.added, true);
    assert.equal(await add(user, "f"), null, "a sixth in 24 hours");
    // A failed one uploaded again is a new upload, so it counts too.
    await client.query("update resumes set parse_status = 'failed' where user_id = $1 and file_hash = 'a'", [user]);
    assert.equal(await add(user, "a"), null);
    assert.equal((await add(user, "a", 7))?.added, true);
    assert.deepEqual(
      (await rows(user))
        .filter((r) => r.file_hash === "a")
        .map((r) => r.parse_status)
        .sort(),
      ["failed", "parsing"],
    );
  });

  it("makes one row of two uploads of a file at once", async () => {
    const user = await newUser();
    const [first, second] = await Promise.all([add(user, "a"), add(user, "a")]);
    assert.deepEqual([first?.added, second?.added].sort(), [false, true]);
    assert.equal(first?.row.id, second?.row.id);
  });

  it("retires the resumes before one: deleted after a day, kept failed without their parse until then, their files deleted", async () => {
    const user = await newUser();
    // A resume of the user's, uploaded age ago, its file stored.
    const insert = async (hash: string, name: string, status: string, age: string) => {
      const { rows: inserted } = await client.query<ResumeRow>(
        `insert into resumes (user_id, file_path, file_hash, parse_status, gemini_profile, uploaded_at)
         values ($1, $2, $3, $4, '{"summary": "s"}', now() - $5::interval)
         returning id, user_id, file_path, parse_status, uploaded_at::text`,
        [user, `${user}/${name}`, hash, status, age],
      );
      await uploadResumeFile(inserted[0]!.file_path, new Uint8Array(Buffer.from("%PDF-1.7")), "application/pdf");
      return inserted[0]!;
    };
    await insert("expired", "Old.pdf", "ready", "3 days");
    await insert("recent", "Recent.pdf", "ready", "3 hours");
    await insert("same", "Same.pdf", "failed", "2 hours");
    const keep = await insert("keep", "Keep.pdf", "ready", "1 hour");
    await insert("newer", "Same.pdf", "parsing", "0 hours");

    await deleteOlderResumes(keep);
    // Same.pdf's file is the newer upload's, still parsing.
    const { data: files } = await supabase.storage.from("resumes").list(user);
    assert.deepEqual(files?.map((file) => file.name).sort(), ["Keep.pdf", "Same.pdf"]);
    assert.deepEqual(
      (await rows(user)).map((r) => [r.file_hash, r.parse_status, r.gemini_profile !== null]),
      [
        ["keep", "ready", true],
        ["newer", "parsing", true],
        ["recent", "failed", false],
        ["same", "failed", false],
      ],
    );
  });
});
