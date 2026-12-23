import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import "../../../../../../env/server.js";
import pg from "pg";
import { embedJobSummaries } from "../jobSummaries.js";
import { embedJobTitles } from "../jobTitles.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const run = randomUUID().slice(0, 8);
const realFetch = globalThis.fetch;
// A 768-dimension embedding whose kth component is k, so what's kept of it shows.
const kept = `[${Array.from({ length: 128 }, (_, k) => k).join(",")}]`;
let companyId: string;
let asked: string[][];

// Gemini's Batch API, answering each batch at once with one embedding per text, and remembering the texts. The database
// is still asked through fetch.
function geminiEmbeds() {
  asked = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).includes(":asyncBatchEmbedContent")) return realFetch(input, init);
    const texts = (
      JSON.parse(String(init!.body)).batch.inputConfig.requests.requests as { request: { content: { parts: { text: string }[] } } }[]
    ).map(({ request }) => request.content.parts[0]!.text);
    asked.push(texts);
    const inlinedResponses = texts.map(() => ({ response: { embedding: { values: Array.from({ length: 768 }, (_, k) => k) } } }));
    return Response.json({
      name: "batches/test",
      metadata: { state: "BATCH_STATE_SUCCEEDED", output: { inlinedEmbedContentResponses: { inlinedResponses } } },
    });
  }) as typeof fetch;
}

async function addJobs(
  jobs: { title: string; content_key?: string; ad?: string; clean_title?: string; level?: string }[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const [n, job] of jobs.entries()) {
    const { rows } = await client.query<{ id: string }>(
      `insert into jobs (company_id, company_name, board_job_id, title, apply_url, content_key, ad, clean_title, level)
       values ($1, 'Acme', $2, $3, 'https://example.com', $4, $5, $6, $7) returning id`,
      [companyId, `${run}-${randomUUID()}-${n}`, job.title, job.content_key, job.ad, job.clean_title, job.level],
    );
    ids.push(rows[0]!.id);
  }
  return ids;
}

describe("embedding", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    const { rows } = await client.query<{ id: string }>(
      `insert into companies (name, job_board, company_board_id) values ('Acme', 'greenhouse', $1) returning id`,
      [`test-embeddings-${run}`],
    );
    companyId = rows[0]!.id;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  after(async () => {
    await client.query("delete from companies where id = $1", [companyId]);
    await client.query("delete from title_embeddings where title like $1", [`%${run}%`]);
    await client.end();
  });

  it("embeds each job summary, built from its row, once, for similarity, keeping its first dimensions, giving it to every job with it", async () => {
    const [chef, nurse] = [`chef ${run}`, `nurse ${run}`];
    const ids = await addJobs([
      { title: `Chef ${run}`, clean_title: chef, level: "mid" },
      { title: `Chef  ${run}`, clean_title: chef, level: "mid" },
      { title: `Nurse ${run}`, clean_title: nurse, level: "entry" },
      { title: `Graduate Nurse ${run}`, clean_title: nurse, level: "entry" },
    ]);
    geminiEmbeds();
    await embedJobSummaries([]);
    assert.deepEqual(asked, []);
    await embedJobSummaries([chef, nurse]);
    assert.deepEqual(asked, [
      [`task: sentence similarity | query: Role: ${chef}. Level: mid.`, `task: sentence similarity | query: Role: ${nurse}. Level: entry.`],
    ]);
    const { rows } = await client.query<{ e: string }>("select summary_embedding::text as e from jobs where id = any($1)", [ids]);
    assert.deepEqual(
      rows.map((row) => row.e),
      [kept, kept, kept, kept],
    );
  });

  it("embeds each clean title once, for similarity, keeping its first dimensions, for every job with it", async () => {
    const [chef, nurse] = [`chef ${run}`, `nurse ${run}`];
    await addJobs([
      { title: `Chef ${run}`, clean_title: chef },
      { title: `Head Chef ${run}`, clean_title: chef },
      { title: `Nurse ${run}`, clean_title: nurse },
    ]);
    geminiEmbeds();
    await embedJobTitles([]);
    assert.deepEqual(asked, []);
    await embedJobTitles([chef, nurse]);
    assert.deepEqual(asked, [[`task: sentence similarity | query: ${chef}`, `task: sentence similarity | query: ${nurse}`]]);
    const { rows } = await client.query<{ e: string }>("select embedding::text as e from title_embeddings where title = any($1)", [
      [chef, nurse],
    ]);
    assert.deepEqual(
      rows.map((row) => row.e),
      [kept, kept],
    );
  });
  it("saves the other embeddings of a batch with a text Gemini refuses", async () => {
    const [refused, fine] = [`a refused ${run}`, `b fine ${run}`];
    await addJobs([refused, fine].map((title) => ({ title, clean_title: title })));
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).includes(":asyncBatchEmbedContent")) return realFetch(input, init);
      const inlinedResponses = [
        { error: { code: 400, message: "blocked" } },
        { response: { embedding: { values: Array.from({ length: 768 }, (_, k) => k) } } },
      ];
      const metadata = { state: "BATCH_STATE_SUCCEEDED", output: { inlinedEmbedContentResponses: { inlinedResponses } } };
      return Response.json({ name: "batches/test", metadata });
    }) as typeof fetch;
    await embedJobTitles([refused, fine]);
    const { rows } = await client.query("select title from title_embeddings where title = any($1)", [[refused, fine]]);
    assert.deepEqual(rows, [{ title: fine }]);
  });
});
