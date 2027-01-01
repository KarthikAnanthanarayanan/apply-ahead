import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { settings } from "../../../../env/server.js";
import pg from "pg";
import { databasePool } from "../../../../database/client.js";
import { ingestCompany, type Company } from "../ingestJobs.js";

const { DATABASE_URL } = process.env;

describe("a sync that can't read the company's stored jobs", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const run = randomUUID().slice(0, 8);
  const company: Company = { id: "", name: `Stored Jobs Test ${run}`, job_board: "greenhouse", company_board_id: `test-stored-${run}` };
  const realFetch = globalThis.fetch;
  const pool = databasePool();
  const realQuery = pool.query.bind(pool);

  before(async () => {
    await client.connect();
    company.id = (
      await client.query<{ id: string }>("insert into companies (name, job_board, company_board_id) values ($1, $2, $3) returning id", [
        company.name,
        company.job_board,
        company.company_board_id,
      ])
    ).rows[0]!.id;
    pool.query = ((text: string, values?: unknown[]) =>
      text.startsWith("select board_job_id")
        ? Promise.reject(new Error("canceling statement due to statement timeout"))
        : realQuery(text, values)) as typeof pool.query;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("https://boards-api.greenhouse.io/")) {
        return Response.json({
          jobs: [
            {
              id: 1,
              title: "Nurse",
              company_name: "Stored Jobs Test",
              location: { name: "Sydney, NSW" },
              updated_at: new Date().toISOString(),
            },
          ],
        });
      }
      return realFetch(input, init);
    }) as typeof fetch;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    pool.query = realQuery;
    await client.query("delete from companies where id = $1", [company.id]);
    await client.end();
  });

  it("stops with an error for pg-boss to retry, instead of saving every job as if none were stored", async () => {
    const errors = await ingestCompany(company, true);
    assert.match(errors.join("\n"), /canceling statement due to statement timeout/);
    const { rows } = await client.query("select id from jobs where company_id = $1", [company.id]);
    assert.equal(rows.length, 0);
  });

  it("counts a failed night when the board is broken, not when it answers 429 or with a bot check, and loads no descriptions", async () => {
    const retries = settings.boardRequestRetries;
    settings.boardRequestRetries = 0;
    company.job_board = "smartrecruiters";
    const loads: string[] = [];
    pool.query = ((text: string, values?: unknown[]) => {
      if (text.startsWith("select board_job_id")) loads.push(text);
      return realQuery(text, values);
    }) as typeof pool.query;
    const failuresAfter = async (status: number, headers = {}) => {
      globalThis.fetch = (async () => new Response("", { status, headers })) as typeof fetch;
      assert.match((await ingestCompany(company, true)).join("\n"), new RegExp(`HTTP ${status}`));
      const { rows } = await client.query<{ fetch_failures: number }>("select fetch_failures from companies where id = $1", [company.id]);
      return rows[0]!.fetch_failures;
    };
    assert.equal(await failuresAfter(429), 0);
    assert.equal(await failuresAfter(500), 1);
    assert.equal(await failuresAfter(429), 1);
    assert.equal(await failuresAfter(403, { "cf-mitigated": "challenge" }), 1);
    assert.equal(await failuresAfter(403), 2);
    assert.equal(loads.length, 5);
    assert.ok(!loads.some((text) => text.includes("description")));
    settings.boardRequestRetries = retries;
  });
});
