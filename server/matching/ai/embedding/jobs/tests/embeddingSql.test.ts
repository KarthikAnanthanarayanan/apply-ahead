import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../../../env/server.js";
import pg from "pg";
import {
  loadUnembeddedJobContents,
  loadUnembeddedJobSummaries,
  saveJobContentEmbeddings,
  saveJobSummaryEmbeddings,
} from "../../../../../../database/queries/jobBoards/ingest/jobs.js";
import { normaliseTitle } from "../../../../../../database/queries/matching/ai/embedding/shared/titles.js";

const { DATABASE_URL } = process.env;

// A unit vector at this cosine similarity to the first axis, in the vector(768) text form.
function at(similarity: number, axis = 1): string {
  const values = new Array<number>(768).fill(0);
  values[0] = similarity;
  values[axis] = Math.sqrt(1 - similarity ** 2);
  return `[${values.join(",")}]`;
}

const client = new pg.Client({ connectionString: DATABASE_URL });
const tag = randomUUID().slice(0, 8);
let company: string;

const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
// A job with this title.
async function job(title: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into jobs (id, company_id, company_name, board_job_id, title)
     values ($1::uuid, $2, 'Acme', $1::text, $3)`,
    [id, company, title],
  );
  return id;
}

async function contentOf(id: string) {
  return (await q("select content_embedding::text as e from jobs where id = $1", [id])).rows[0].e;
}

async function summaryOf(id: string) {
  return (await q("select summary_embedding::text as e from jobs where id = $1", [id])).rows[0].e;
}

// Runs the embedding-matching SQL inside a transaction that is rolled back.
describe("embedding matching SQL", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    await q("begin");
    company = (
      await q("insert into companies (name, job_board, company_board_id) values ('Acme', 'lever', $1) returning id", [`test-${tag}`])
    ).rows[0].id;
  });

  after(async () => {
    await q("rollback");
    await client.end();
  });

  it("normalises a title as normaliseTitle does, as the database's title keys do", async () => {
    for (const title of [
      "  Senior\t\tData   Analyst \n",
      "ÉCOLE Nurse",
      "A\u00a0B",
      "x\u2003y",
      "a\u202fb",
      "a\u0085b",
      "\tchef",
      "Lead  -  Engineer (VIC)",
    ]) {
      const { rows } = await q("select lower(regexp_replace(trim($1), '\\s+', ' ', 'g')) as t", [title]);
      assert.equal(rows[0].t, normaliseTitle(title), JSON.stringify(title));
    }
  });

  it("treats exactly the characters this database's \\s matches as whitespace, as normaliseTitle does", async () => {
    const { rows } = await q("select c from generate_series(1, 65533) c where c not between 55296 and 57343 and chr(c) ~ '\\s' order by c");
    const database = rows.map((row) => row.c as number);
    const ours = Array.from({ length: 65533 }, (_, i) => i + 1).filter(
      (c) => (c < 55296 || c > 57343) && normaliseTitle(`a${String.fromCharCode(c)}b`) === "a b",
    );
    assert.deepEqual(ours, database);
  });

  it("shares one content embedding among jobs with the same content key, and lists the keys still without one", async () => {
    const key = `key ${tag}`;
    const first = await job(`content a ${tag}`);
    await q("update jobs set content_key = $2, description = 'Duties' where id = $1", [first, key]);
    assert.deepEqual(await loadUnembeddedJobContents([key], null, 10, client), [], "not a job without an ad");
    await q("update jobs set ad = 'Duties' where id = $1", [first]);
    assert.deepEqual(await loadUnembeddedJobContents([key], null, 10, client), [
      { content_key: key, title: `content a ${tag}`, ad: "Duties" },
    ]);
    assert.equal(await saveJobContentEmbeddings([{ content_key: key, embedding: at(0.5) }], client), 1);
    assert.deepEqual(await loadUnembeddedJobContents([key], null, 10, client), []);

    // A job saved later with the key takes the embedding; one whose key changes loses it until it's embedded.
    const second = await job(`content b ${tag}`);
    await q("update jobs set content_key = $2 where id = $1", [second, key]);
    assert.equal(await contentOf(second), await contentOf(first));
    await q("update jobs set content_key = $2 where id = $1", [second, `other ${key}`]);
    assert.equal(await contentOf(second), null);
    await q("update jobs set content_key = $2, level = 'mid' where id = $1", [first, key]);
    assert.notEqual(await contentOf(first), null, "a save that keeps the key keeps the embedding");
  });

  it("pages summaries on clean title and level, so a page ending partway through a title's levels skips none", async () => {
    const cleanTitle = `paged ${tag}`;
    for (const level of [null, "entry", "senior"]) {
      const id = await job(`Paged ${tag}`);
      await q("update jobs set clean_title = $2, level = $3 where id = $1", [id, cleanTitle, level]);
    }
    const pages = [];
    let after: [string, string] | null = null;
    while (true) {
      const rows = await loadUnembeddedJobSummaries([cleanTitle], after, 1, client);
      if (rows.length === 0) break;
      pages.push(rows);
      after = [rows.at(-1)!.clean_title, rows.at(-1)!.level ?? ""];
    }
    assert.deepEqual(pages, [
      [{ clean_title: cleanTitle, level: null }],
      [{ clean_title: cleanTitle, level: "entry" }],
      [{ clean_title: cleanTitle, level: "senior" }],
    ]);
  });

  it("shares one summary embedding among jobs alike in clean title and level, keeping its first 128 dimensions", async () => {
    const cleanTitle = `summary ${tag}`;
    const first = await job(`Summary ${tag}`);
    await q("update jobs set clean_title = $2 where id = $1", [first, cleanTitle]);
    assert.deepEqual(await loadUnembeddedJobSummaries([cleanTitle], null, 10, client), [{ clean_title: cleanTitle, level: null }]);
    const embedding = `[${Array.from({ length: 128 }, (_, k) => (k === 0 ? 1 : 0)).join(",")}]`;
    assert.equal(await saveJobSummaryEmbeddings([{ clean_title: cleanTitle, level: null, embedding }], client), 1);
    assert.deepEqual(await loadUnembeddedJobSummaries([cleanTitle], null, 10, client), []);
    assert.equal(await summaryOf(first), embedding);

    // A job saved later alike in both takes the embedding; one whose level changes loses it until it's embedded.
    const second = await job(`Graduate Summary ${tag}`);
    await q("update jobs set clean_title = $2 where id = $1", [second, cleanTitle]);
    assert.equal(await summaryOf(second), embedding);
    await q("update jobs set clean_title = $2, level = 'mid' where id = $1", [second, cleanTitle]);
    assert.equal(await summaryOf(second), null);
    await q("update jobs set clean_title = $2, ad = 'Changed', employment_type = 'graduate' where id = $1", [first, cleanTitle]);
    assert.equal(await summaryOf(first), embedding, "a save that keeps both keeps the embedding");
  });
});
