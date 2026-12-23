import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import pg from "pg";
import "../../../../../env/server.js";
import { supabase } from "../../../../../database/client.js";
import { downloadResumeFile, uploadResumeFile } from "../../../../../database/queries/matching/profile/parsing/resumes.js";
import { parseResume } from "../parseResume.js";
import { answerWith, docx, gemini, pdfWith, PROFILE, RESUME_TEXT } from "./fakeResumeAndGemini.js";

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

// The user's resume, a new upload still parsing, with its file stored unless it's null.
const resume = async (file: Uint8Array | null) => {
  if (file) await uploadResumeFile(user, file, "application/pdf");
  else await supabase.storage.from("resumes").remove([user]);
  await client.query(
    `insert into resumes (user_id, file_hash) values ($1, $2)
     on conflict (user_id) do update set file_hash = excluded.file_hash, uploaded_at = now(), parse_status = 'parsing', gemini_profile = null`,
    [user, file ? createHash("sha256").update(file).digest("hex") : randomUUID()],
  );
};
const status = async () =>
  (await client.query<{ parse_status: string }>("select parse_status from resumes where user_id = $1", [user])).rows[0]?.parse_status;
const parse = (lastAttempt = false) => parseResume(user, lastAttempt);

// Against the database and Storage: a user's resumes, each with its file stored, parsed with Gemini's answers stubbed.
describe("parseResume", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
  });

  after(async () => {
    await supabase.storage.from("resumes").remove([user]);
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
  });

  it("deletes the file once its parse is saved, keeping only the parse", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    await resume(pdfOf(RESUME_TEXT));
    await parse();
    assert.deepEqual([calls.count, await status(), await downloadResumeFile(user)], [1, "ready", null]);
  });

  it("fails an invoice, a letter, an essay, a recipe and a broken file at once, without asking Gemini, and deletes the file", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    for (const text of [
      `TAX INVOICE\nInvoice number 10423\nDate 12/03/2027\nWidget x 4 $120.00\nTotal $132.00\n${"Payment due in 30 days\n".repeat(8)}`,
      `Dear Sir or Madam,\n${"I am writing to complain about the parking fines issued on 3 March 2027.\n".repeat(3)}Yours sincerely`,
      "The industrial revolution began in Britain around 1760 and moved work from homes to factories.\n".repeat(3),
      `Banana bread recipe from 2019.\n${"Mash the bananas and fold in the flour.\n".repeat(10)}`,
    ]) {
      await resume(pdfOf(text));
      await parse();
      assert.deepEqual([await status(), await downloadResumeFile(user)], ["failed", null], text.slice(0, 30));
    }
    await resume(Buffer.from("%PDF-1.7 nothing a PDF has"));
    await parse();
    assert.equal(await status(), "failed");
    assert.equal(calls.count, 0);
  });

  it("reads a resume holding one very long word without holding up the worker", async () => {
    gemini(() => answerWith(PROFILE));
    await resume(docx(`Experience, Education 2024, Skills ${"a".repeat(60_000)}`));
    let longest = 0;
    let last = performance.now();
    const tick = () => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    };
    const timer = setInterval(tick, 10);
    await parse();
    clearInterval(timer);
    tick();
    assert.equal(await status(), "ready");
    assert.ok(longest < 1_000, `held up for ${Math.round(longest)} ms`);
  });

  it("fails one whose file is already gone on its last attempt, asking for it again", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    await resume(null);
    await parse(true);
    assert.deepEqual([calls.count, await status()], [0, "failed"]);
  });

  it("throws away the parse of an upload replaced while it was parsed, leaving the newer one parsing with its file", async () => {
    await resume(pdfOf(RESUME_TEXT));
    gemini(async () => {
      await client.query("update resumes set file_hash = 'newer', uploaded_at = now() where user_id = $1", [user]);
      return answerWith(PROFILE);
    });
    await parse();
    const { rows } = await client.query("select file_hash, parse_status, gemini_profile from resumes where user_id = $1", [user]);
    assert.deepEqual(rows, [{ file_hash: "newer", parse_status: "parsing", gemini_profile: null }]);
    assert.ok(await downloadResumeFile(user));
  });

  it("never reads another upload's file as this one: the job is retried, and nothing is saved or deleted", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    await resume(pdfOf(RESUME_TEXT));
    await uploadResumeFile(user, pdfOf(`${RESUME_TEXT}\nAnother upload`), "application/pdf");
    await assert.rejects(parse());
    assert.deepEqual([calls.count, await status()], [0, "parsing"]);
    assert.ok(await downloadResumeFile(user));
  });

  it("reads a replaced resume while the cache in front of Storage still serves the one before", async () => {
    const calls = gemini(() => answerWith(PROFILE));
    const throughGemini = globalThis.fetch;
    const cached = new Map<string, Response>();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes("/storage/v1/object/") || (init?.method ?? "GET") !== "GET") return throughGemini(input, init);
      if (!cached.has(url)) cached.set(url, await throughGemini(input, init));
      return cached.get(url)!.clone();
    }) as typeof fetch;
    await resume(pdfOf(RESUME_TEXT));
    await parse();
    await resume(pdfOf(`${RESUME_TEXT}\nReplaced`));
    await parse();
    assert.deepEqual([calls.count, await status()], [2, "ready"]);
  });

  it("still fails the job, to be retried, when Gemini fails and the resume is there", async () => {
    gemini(() => new Response("{}", { status: 500 }));
    await resume(pdfOf(RESUME_TEXT));
    await assert.rejects(parse());
    assert.equal(await status(), "parsing");
  });

  it("deletes the file on the last attempt when the resume was deleted while it was parsed", async () => {
    await resume(pdfOf(RESUME_TEXT));
    gemini(async () => {
      await client.query("delete from resumes where user_id = $1", [user]);
      return new Response("{}", { status: 500 });
    });
    await parse(true);
    assert.deepEqual([await status(), await downloadResumeFile(user)], [undefined, null]);
  });
});
