import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import pg from "pg";
import "../../../../../database/env.js";
import { supabase } from "../../../../../database/client.js";
import { downloadResumeFile, uploadResumeFile, type ResumeRow } from "../../../../../database/queries/resumes.js";
import { parseResume } from "../parseResume.js";
import { answerWith, gemini, pdfWith, PROFILE, quietly, RESUME_TEXT } from "./fakeResumeAndGemini.js";

const { DATABASE_URL } = process.env;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// A PDF of the text, a line at a time.
const pdfOf = (text: string) =>
  pdfWith(
    deflateSync(
      Buffer.from(
        text
          .split("\n")
          .map((line, i) => `BT /F1 8 Tf 10 ${790 - i * 10} Td (${line.replace(/[\\()]/g, "\\$&")}) Tj ET`)
          .join("\n"),
      ),
    ),
  );

const client = new pg.Client({ connectionString: DATABASE_URL });
const user = randomUUID();

// A resume of the user's, still parsing, uploaded at, with the file stored unless it's null.
const resume = async (name: string, file: Uint8Array | null, uploadedAt = new Date().toISOString()): Promise<ResumeRow> => {
  const path = `${user}/${name}`;
  if (file) await uploadResumeFile(path, file, "application/pdf");
  const { rows } = await client.query<ResumeRow>(
    `insert into resumes (user_id, file_path, file_hash, uploaded_at, parse_status) values ($1, $2, $3, $4, 'parsing')
     returning id, user_id, file_path, uploaded_at::text, parse_status`,
    [user, path, randomUUID(), uploadedAt],
  );
  return rows[0]!;
};
const statusOf = async (row: ResumeRow) =>
  (await client.query<{ parse_status: string }>("select parse_status from resumes where id = $1", [row.id])).rows[0]?.parse_status;
const parse = (row: ResumeRow) => quietly(() => parseResume(async () => {}, { userId: user, resumeId: row.id }, false));

// Against the database and Storage: a user's resumes, each with its file stored, parsed with Gemini's answers stubbed.
describe("parseResume", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
  });

  after(async () => {
    const { data } = await supabase.storage.from("resumes").list(user);
    if (data?.length) await supabase.storage.from("resumes").remove(data.map((file) => `${user}/${file.name}`));
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
  });

  it("deletes the file once its parse is saved, keeping only the parse and the file's path for its name", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    const row = await resume("saved.pdf", pdfOf(RESUME_TEXT));
    await parse(row);
    assert.deepEqual([calls.count, await statusOf(row), await downloadResumeFile(row.file_path)], [1, "ready", null]);
  });

  it("fails an invoice, a letter, an essay and a recipe without asking Gemini, and deletes the file", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    for (const text of [
      `TAX INVOICE\nInvoice number 10423\nDate 12/03/2026\nWidget x 4 $120.00\nTotal $132.00\n${"Payment due in 30 days\n".repeat(8)}`,
      `Dear Sir or Madam,\n${"I am writing to complain about the parking fines issued on 3 March 2026.\n".repeat(3)}Yours sincerely`,
      "The industrial revolution began in Britain around 1760 and moved work from homes to factories.\n".repeat(3),
      `Banana bread recipe from 2019.\n${"Mash the bananas and fold in the flour.\n".repeat(10)}`,
    ]) {
      const row = await resume("letter.pdf", pdfOf(text));
      await parse(row);
      assert.deepEqual([await statusOf(row), await downloadResumeFile(row.file_path)], ["failed", null], text.slice(0, 30));
    }
    assert.equal(calls.count, 0);
  });

  it("fails one whose file is already gone, asking for it again", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    const row = await resume("gone.pdf", null);
    await parse(row);
    assert.deepEqual([calls.count, await statusOf(row)], [0, "failed"]);
  });

  it("deletes the file of one a newer upload replaced, without parsing it", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    const older = await resume("older.pdf", pdfOf(RESUME_TEXT), "2026-12-02T00:00:00Z");
    await resume("newer.pdf", pdfOf(RESUME_TEXT));
    await parse(older);
    assert.deepEqual([calls.count, await statusOf(older), await downloadResumeFile(older.file_path)], [0, "failed", null]);
  });

  it("still fails the job, to be retried, when Gemini fails and the resume is there", async () => {
    gemini(() => new Response("{}", { status: 500 }));
    const row = await resume("retried.pdf", pdfOf(RESUME_TEXT));
    await assert.rejects(parse(row));
    assert.equal(await statusOf(row), "parsing");
  });

  it("stops quietly when the resume was deleted while it was parsed", async () => {
    const row = await resume("deleted.pdf", pdfOf(RESUME_TEXT));
    gemini(async () => {
      await client.query("delete from resumes where id = $1", [row.id]);
      return new Response("{}", { status: 500 });
    });
    await parse(row);
    assert.deepEqual([await statusOf(row), await downloadResumeFile(row.file_path)], [undefined, null]);
  });
});
