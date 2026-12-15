import assert from "node:assert/strict";
import { describe, it, after, before } from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { fileNameOf, loadResumeStatus } from "../loadParsedResume.js";
import { resumeFilePath } from "../uploadResume.js";
import "../../../../../database/env.js";

describe("resumeFilePath and fileNameOf", () => {
  it("store a file under the name it was uploaded under, which reads back from the path", () => {
    for (const name of [
      "Jo Citizen Resume (2).pdf",
      "Résumé – Zoë O'Brien.docx",
      "简历.pdf",
      "cv=final+v2#3?.pdf",
      'a~b[1]{2}^"<>|`:*%.pdf',
      "emoji 🎓.pdf",
    ]) {
      const path = resumeFilePath("u1", name, "pdf");
      assert.match(path, /^u1\/[A-Za-z0-9 ._()!'&@,;$=-]+$/, path); // only characters Storage takes in a key
      assert.equal(fileNameOf(path), name);
    }
    assert.equal(resumeFilePath("u1", "Résumé.pdf", "pdf"), "u1/R=C3=A9sum=C3=A9.pdf");
    assert.equal(resumeFilePath("u1", "/tmp/My  Resume.pdf", "pdf"), "u1/My Resume.pdf"); // without its folder, on one line
    assert.equal(resumeFilePath("u1", "a\u0000b.pdf", "pdf"), "u1/a b.pdf");
  });

  it("keeps a key's last part to 255 characters, cutting only between characters", () => {
    const long = resumeFilePath("u1", "é".repeat(100), "pdf");
    assert.equal(long, `u1/${"=C3=A9".repeat(42)}`);
    assert.equal(fileNameOf(long), "é".repeat(42));
    assert.equal(resumeFilePath("u1", "x".repeat(300), "pdf"), `u1/${"x".repeat(255)}`);
  });

  it("names a file without a usable name resume, and reads a path without a name as none", () => {
    assert.equal(resumeFilePath("u1", null, "docx"), "u1/resume.docx");
    assert.equal(resumeFilePath("u1", "C:\\folder\\", "pdf"), "u1/resume.pdf");
    assert.equal(resumeFilePath("u1", "..", "pdf"), "u1/resume.pdf");
    assert.equal(resumeFilePath("u1", "  ", "pdf"), "u1/resume.pdf");
    assert.equal(fileNameOf("u1/"), null);
  });
});

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const user = randomUUID();

// The user's newest upload, still parsing, uploaded this long ago, stored under the name it was uploaded under.
const parsing = async (age: string) =>
  (
    await client.query<{ id: string }>(
      `insert into resumes (user_id, file_path, file_hash, uploaded_at, parse_status)
       values ($1, $2, $3, now() - $4::interval, 'parsing') returning id`,
      [user, `${user}/R=C3=A9sum=C3=A9.pdf`, randomUUID(), age],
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
    assert.deepEqual(await loadResumeStatus(user), { resumeId, status: "failed", profile: null, fileName: "Résumé.pdf" });
  });

  it("says a resume uploaded a few minutes ago is still parsing", async () => {
    const resumeId = await parsing("10 minutes");
    assert.deepEqual(await loadResumeStatus(user), { resumeId, status: "parsing", profile: null, fileName: "Résumé.pdf" });
  });
});
