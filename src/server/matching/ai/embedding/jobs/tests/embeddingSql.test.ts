import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import "../../../../../../env/server.js";
import pg from "pg";
import { closeDatabasePool, useDatabaseForTests } from "../../../../../../database/client.js";
import {
  loadUnembeddedJobSummaries,
  saveJobContentEmbeddings,
  saveJobSummaryEmbeddings,
} from "../../../../../../database/queries/jobBoards/ingest/jobs.js";
import { normaliseTitle } from "../../../../../../database/queries/matching/ai/embedding/shared/titles.js";

const { DATABASE_URL } = process.env;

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

  beforeEach(() => useDatabaseForTests(client));
  afterEach(() => useDatabaseForTests(null));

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

  it("pages summaries on clean title and level, so a page ending partway through a title's levels skips none", async () => {
    const cleanTitle = `paged ${tag}`;
    for (const level of [null, "entry", "senior"]) {
      const id = await job(`Paged ${tag}`);
      await q("update jobs set clean_title = $2, level = $3 where id = $1", [id, cleanTitle, level]);
    }
    const pages = [];
    let after: [string, string] | null = null;
    while (true) {
      const rows = await loadUnembeddedJobSummaries([cleanTitle], after, 1);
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
    assert.deepEqual(await loadUnembeddedJobSummaries([cleanTitle], null, 10), [{ clean_title: cleanTitle, level: null }]);
    const embedding = `[${Array.from({ length: 128 }, (_, k) => (k === 0 ? 1 : 0)).join(",")}]`;
    await saveJobSummaryEmbeddings([{ clean_title: cleanTitle, level: null, embedding }]);
    assert.deepEqual(await loadUnembeddedJobSummaries([cleanTitle], null, 10), []);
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

describe("saving content and summary embeddings at the same time", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  let companyId: string;

  before(async () => {
    await db.connect();
    const { rows } = await db.query("insert into companies (name, job_board, company_board_id) values ('Acme', 'lever', $1) returning id", [
      `test-saves-${tag}`,
    ]);
    companyId = rows[0].id;
  });

  after(async () => {
    await db.query("delete from companies where id = $1", [companyId]);
    await db.end();
    await closeDatabasePool();
  });

  it("saves every embedding without a deadlock", async () => {
    const keys = Array.from({ length: 1000 }, (_, i) => `${tag} ${String(i).padStart(4, "0")}`);
    await db.query(
      `insert into jobs (company_id, company_name, board_job_id, title, content_key, clean_title)
       select $1, 'Acme', content_key, 'Nurse', content_key, clean_title from unnest($2::text[], $3::text[]) as k (content_key, clean_title)`,
      [companyId, keys, keys.toReversed()],
    );
    const embedding = `[1${",0".repeat(127)}]`;
    for (let round = 0; round < 20; round++) {
      await db.query("update jobs set content_embedding = null, summary_embedding = null where company_id = $1", [companyId]);
      const saves = await Promise.allSettled([
        saveJobContentEmbeddings(keys.map((content_key) => ({ content_key, embedding }))),
        saveJobSummaryEmbeddings(keys.map((clean_title) => ({ clean_title, level: null, embedding }))),
      ]);
      assert.deepEqual(
        saves.filter((save) => save.status === "rejected"),
        [],
      );
      const { rows } = await db.query(
        `select count(*)::int as saved from jobs
         where company_id = $1 and content_embedding::text = $2 and summary_embedding::text = $2`,
        [companyId, embedding],
      );
      assert.equal(rows[0].saved, keys.length);
    }
  });
});
