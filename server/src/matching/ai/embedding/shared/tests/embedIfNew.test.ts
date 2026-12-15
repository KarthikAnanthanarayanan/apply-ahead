import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import "../../../../../../../database/env.js";
import pg from "pg";
import { embedIfNew } from "../embedIfNew.js";
import { SUMMARY_DIMENSIONS } from "../embedInBatches.js";
import { dailyQuotaUsedUp } from "../../../setup/geminiClient.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const run = randomUUID().slice(0, 8);
const realFetch = globalThis.fetch;
// A 768-dimension embedding whose kth component is k, so what's kept of it shows.
const kept = `[${Array.from({ length: SUMMARY_DIMENSIONS }, (_, k) => k).join(",")}]`;
let asked: string[][];

// Gemini, answering each embedContent request with one embedding per text, and remembering the texts. The database
// is still asked through fetch.
function geminiEmbeds() {
  asked = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).includes(":batchEmbedContents")) return realFetch(input, init);
    const texts = (JSON.parse(String(init!.body)).requests as { content: { parts: { text: string }[] } }[]).map(
      (request) => request.content.parts[0]!.text,
    );
    asked.push(texts);
    return Response.json({ embeddings: texts.map(() => ({ values: Array.from({ length: 768 }, (_, k) => k) })) });
  }) as typeof fetch;
}

describe("embedIfNew", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(() => client.connect());

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  after(async () => {
    await client.query("delete from role_summaries where summary like $1", [`%${run}%`]);
    await client.query("delete from title_embeddings where title like $1", [`%${run}%`]);
    await client.end();
  });

  it("embeds the role summaries role_summaries doesn't have, once each, in one request, and makes none when it has them all", async () => {
    const [chef, nurse, midwife] = [`Role: chef ${run}.`, `Role: nurse ${run}.`, `Role: midwife ${run}.`];
    await client.query("insert into role_summaries (summary, embedding) values ($1, $2)", [chef, `[${Array(SUMMARY_DIMENSIONS).fill(1)}]`]);
    geminiEmbeds();
    assert.equal(await embedIfNew([nurse, chef, nurse, midwife], "role_summaries", "summary", "role summaries", null), 2);
    assert.deepEqual(asked, [[`task: sentence similarity | query: ${nurse}`, `task: sentence similarity | query: ${midwife}`]]);
    const { rows } = await client.query<{ e: string }>("select embedding::text as e from role_summaries where summary = $1", [nurse]);
    assert.equal(rows[0]!.e, kept);
    await embedIfNew([chef], "role_summaries", "summary", "role summaries", null);
    await embedIfNew([], "role_summaries", "summary", "role summaries", null);
    assert.equal(asked.length, 1);
  });

  it("embeds the titles given that title_embeddings doesn't have", async () => {
    geminiEmbeds();
    assert.equal(await embedIfNew([`nurse ${run}`, `nurse ${run}`], "title_embeddings", "title", "titles", null), 1);
    assert.equal(await embedIfNew([`nurse ${run}`], "title_embeddings", "title", "titles", null), 0);
    assert.deepEqual(asked, [[`task: sentence similarity | query: nurse ${run}`]]);
  });

  // Runs last: the client skips a used-up daily quota for an hour.
  it("throws when Gemini's daily quota runs out", async () => {
    const quota = JSON.stringify({ error: { code: 429, details: [{ violations: [{ quotaId: "EmbedContentRequestsPerDay" }] }] } });
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
      String(input).includes(":batchEmbedContents") ? new Response(quota, { status: 429 }) : realFetch(input, init)) as typeof fetch;
    const warn = console.warn;
    console.warn = () => {};
    try {
      const chef = `Role: chef ${run}.`; // stored by the role summaries test
      await assert.rejects(
        embedIfNew([chef, `Role: baker ${run}.`], "role_summaries", "summary", "role summaries", null),
        dailyQuotaUsedUp,
      );
    } finally {
      console.warn = warn;
    }
  });
});
