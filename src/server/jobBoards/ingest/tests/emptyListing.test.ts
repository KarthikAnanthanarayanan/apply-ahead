import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { settings } from "../../../../env/server.js";
import pg from "pg";
import { deleteDuplicateOracleJobs, deleteUnsyncedJobs } from "../../../../database/queries/jobBoards/ingest/jobs.js";
import { ingestCompany, type Company } from "../ingestJobs.js";

const { DATABASE_URL } = process.env;

const client = new pg.Client({ connectionString: DATABASE_URL });
const run = randomUUID().slice(0, 8);
const company: Company = { id: "", name: `Empty Listing Test ${run}`, job_board: "greenhouse", company_board_id: `test-empty-${run}` };
let listed: Record<string, unknown>[] = [];
let total = 0;
let asked: string[] = [];
const workdayHost = `test-towns-${run}`;
let workdayTowns: string[] = [];
const realFetch = globalThis.fetch;

const posting = (id: number) => ({
  id,
  title: `Nurse ${run} ${id}`,
  name: `Nurse ${run} ${id}`,
  company_name: company.name,
  location: { name: "Sydney, NSW", city: "Sydney", country: "au" },
  updated_at: "2000-01-01T00:00:00Z", // last in the feed, so other test files paging its newest jobs never meet these
  absolute_url: `https://example.com/jobs/${id}`,
  content: `&lt;p&gt;Care for patients on ward ${id}.&lt;/p&gt;`,
});
// the postings with ids from first to last
const postings = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => posting(first + i));

const emptiedAt = async () =>
  (await client.query<{ emptied_at: string | null }>("select emptied_at::text from companies where id = $1", [company.id])).rows[0]!
    .emptied_at;
const syncedAt = async () =>
  (await client.query<{ synced_at: string | null }>("select synced_at::text from companies where id = $1", [company.id])).rows[0]!
    .synced_at;
const openCount = async () =>
  (await client.query("select id from jobs where company_id = $1 and apply_url <> ''", [company.id])).rows.length;
const jobCount = async () => (await client.query("select id from jobs where company_id = $1", [company.id])).rows.length;
const storedIds = async () =>
  (await client.query<{ board_job_id: string }>("select board_job_id from jobs where company_id = $1", [company.id])).rows
    .map((row) => Number(row.board_job_id))
    .sort((a, b) => a - b);

// The company with no jobs and no emptied_at, then a night that stores these postings
const storeOnly = async (stored: Record<string, unknown>[]) => {
  await client.query("delete from jobs where company_id = $1", [company.id]);
  await client.query("update companies set emptied_at = null where id = $1", [company.id]);
  listed = stored;
  await night();
};

// The company as the night's dispatch reads it, then synced: a retry the same night reuses what was dispatched.
const night = async (attempts = 1) => {
  company.emptied_at = await emptiedAt();
  for (let attempt = 0; attempt < attempts; attempt++) assert.deepEqual(await ingestCompany(company, true), []);
};

describe("a board whose listing drops below half its stored jobs", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  before(async () => {
    await client.connect();
    company.id = (
      await client.query<{ id: string }>("insert into companies (name, job_board, company_board_id) values ($1, $2, $3) returning id", [
        company.name,
        company.job_board,
        company.company_board_id,
      ])
    ).rows[0]!.id;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith(`https://boards-api.greenhouse.io/v1/boards/${company.company_board_id}/jobs`))
        return Response.json({ jobs: listed });
      if (url.startsWith(`https://api.smartrecruiters.com/v1/companies/${company.company_board_id}/postings`)) {
        asked.push(url.split("/").at(-1)!);
        return url.includes("?")
          ? Response.json({ content: listed.slice(Number(new URL(url).searchParams.get("offset"))), totalFound: total })
          : new Response("", { status: 404 });
      }
      if (url === `https://${workdayHost}.wd3.myworkdayjobs.com/wday/cxs/${workdayHost}/careers/jobs`) {
        const { offset } = JSON.parse(String(init!.body));
        return Response.json({
          total: total || workdayTowns.length,
          facets: [{ facetParameter: "locations", values: [...new Set(workdayTowns)].map((town) => ({ id: town, descriptor: town })) }],
          jobPostings: workdayTowns
            .map((town, i) => ({ title: `Nurse ${run} ${i}`, externalPath: `/job/${town}/Nurse_JR${i}`, locationsText: town }))
            .slice(offset, offset + 20),
        });
      }
      if (url.startsWith(`https://${workdayHost}.wd3.myworkdayjobs.com/`)) return new Response("", { status: 404 });
      return realFetch(input, init);
    }) as typeof fetch;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await client.query("delete from companies where id = $1", [company.id]);
    await client.end();
  });

  it("keeps the missing jobs for a night, however often that night's sync is retried, and saves the new ones", async () => {
    await storeOnly(postings(1, 20));
    listed = [posting(1), posting(21)];
    await night(2);
    assert.equal(await jobCount(), 21);
    assert.notEqual(await emptiedAt(), null);
  });

  it("deletes the missing jobs when the next night's listing is still that small", async () => {
    await night();
    assert.deepEqual(await storedIds(), [1, 21]);
    assert.equal(await emptiedAt(), null);
  });

  it("forgets the drop once the board lists most of its jobs again, deleting only those still missing", async () => {
    await storeOnly(postings(1, 20));
    listed = postings(1, 1);
    await night();
    assert.equal(await jobCount(), 20);
    listed = postings(1, 19);
    await night();
    assert.equal(await jobCount(), 19);
    assert.equal(await emptiedAt(), null);
  });

  it("deletes the missing jobs straight away when fewer than 10 are stored", async () => {
    await storeOnly(postings(1, 8));
    listed = postings(1, 2);
    await night();
    assert.deepEqual(await storedIds(), [1, 2]);
    assert.equal(await emptiedAt(), null);
  });

  it("deletes jobs straight away when the board still lists them but overseas", async () => {
    await storeOnly(postings(1, 20));
    listed = postings(1, 20).map((job) => (job.id > 2 ? { ...job, location: { name: "New York City, NY; Seattle, WA" } } : job));
    await night();
    assert.deepEqual(await storedIds(), [1, 2]);
    assert.equal(await emptiedAt(), null);
  });

  it("keeps the jobs for a night when the listing is empty, however few are stored, deleting them when the next one is empty too", async () => {
    await storeOnly(postings(1, 5));
    listed = [];
    await night();
    assert.equal(await jobCount(), 5);
    assert.notEqual(await emptiedAt(), null);
    await night();
    assert.equal(await jobCount(), 0);
    assert.equal(await emptiedAt(), null);
  });

  it("deletes the missing jobs when a board's list ends before the total it gives, counts it as a full sync, and asks only for the descriptions not stored yet", async () => {
    company.job_board = "smartrecruiters";
    settings.syncStartIntervalMs = 0;
    await storeOnly(postings(1, 5));
    await client.query("update jobs set description = '<p>Care</p>' where company_id = $1 and board_job_id = '1'", [company.id]);
    asked = [];
    const synced = await syncedAt();
    listed = postings(1, 4);
    total = 5;
    await night();
    assert.deepEqual(await storedIds(), [1, 2, 3, 4]);
    assert.notEqual(await syncedAt(), synced);
    assert.deepEqual(
      asked.map((request) => (request.startsWith("postings?") ? "list" : request)),
      ["list", "list", "2", "3", "4"],
    );
    const { rows } = await client.query("select description from jobs where company_id = $1 and board_job_id = '1'", [company.id]);
    assert.deepEqual(rows, [{ description: "<p>Care</p>" }]);
    total = 0;
  });

  it("deletes the jobs nobody applied to once the last full sync is too old, which a held-back night doesn't change, and brings them back after the next one", async () => {
    company.job_board = "greenhouse";
    await storeOnly(postings(1, 20));
    assert.notEqual(await syncedAt(), null);
    await client.query("update companies set synced_at = now() - interval '3651 days' where id = $1", [company.id]);
    const user = randomUUID();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
    await client.query(
      "insert into job_matches (user_id, job_id, applied_at) select $1, id, now() from jobs where company_id = $2 and board_job_id = '1'",
      [user, company.id],
    );
    listed = [];
    await night();
    await deleteUnsyncedJobs(3650, 3660);
    assert.deepEqual([await openCount(), await storedIds()], [0, [1]]);
    listed = postings(1, 20);
    await night();
    await deleteUnsyncedJobs(3650, 3650);
    assert.equal(await openCount(), 20);
    await client.query("delete from auth.users where id = $1", [user]);
  });

  it("never deletes Prosple's jobs for that, whose list stops short of the total it gives every night", async () => {
    await client.query("update companies set job_board = 'prosple', synced_at = now() - interval '3651 days' where id = $1", [company.id]);
    await deleteUnsyncedJobs(3650, 3650);
    assert.equal(await openCount(), 20);
  });

  it("deletes an Oracle job already saved under a lower company id on the same pod, unless someone applied to it", async () => {
    const ids: string[] = Array.from({ length: 4 }, () => randomUUID()).sort();
    const boards = [`test-${run}.fa/CX`, `TEST-${run}.fa/CX_1`, `test-${run}.fa/CX_1001`, `other-${run}.fa/CX`];
    const user = randomUUID();
    try {
      await client.query(
        "insert into companies (id, name, job_board, company_board_id) select id, $3, 'oracle', board from unnest($1::uuid[], $2::text[]) as t (id, board)",
        [ids, boards, company.name],
      );
      await client.query(
        `insert into jobs (company_id, company_name, board_job_id, title, apply_url)
         select id, $2, job, 'Nurse', 'https://' || replace(lower(board), '/', '.oraclecloud.com/sites/') || '/job/' || job
         from unnest($1::uuid[], $3::text[]) as t (id, board), unnest(array['1', '2']) job`,
        [ids, company.name, boards],
      );
      await client.query("insert into jobs (company_id, company_name, board_job_id, title, apply_url) values ($1, $2, '3', 'Nurse', $3)", [
        ids[2],
        company.name,
        `https://test-${run}.fa.oraclecloud.com/sites/CX_1001/job/3`,
      ]);
      await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
      await client.query("insert into profiles (id) values ($1)", [user]);
      await client.query(
        "insert into job_matches (user_id, job_id, applied_at) select $1, id, now() from jobs where company_id = $2 and board_job_id = '2'",
        [user, ids[1]],
      );
      await deleteDuplicateOracleJobs();
      const { rows } = await client.query<{ company_id: string; board_job_id: string }>(
        "select company_id, board_job_id from jobs where company_id = any ($1::uuid[]) order by company_id, board_job_id",
        [ids],
      );
      assert.deepEqual(
        rows.map((row) => `${ids.indexOf(row.company_id)}:${row.board_job_id}`),
        ["0:1", "0:2", "1:2", "2:3", "3:1", "3:2"],
      );
    } finally {
      await client.query("delete from auth.users where id = $1", [user]);
      await client.query("delete from companies where id = any ($1::uuid[])", [ids]);
    }
  });

  it("keeps a Workday job in a small town while the site still lists it, and deletes it once it's gone", async () => {
    await client.query("delete from jobs where company_id = $1", [company.id]);
    company.job_board = "workday";
    company.company_board_id = `${workdayHost}.wd3/careers`;
    settings.syncStartIntervalMs = 0;
    await client.query("update companies set emptied_at = null, job_board = $2, company_board_id = $3 where id = $1", [
      company.id,
      company.job_board,
      company.company_board_id,
    ]);
    await client.query(
      `insert into jobs (company_id, company_name, board_job_id, title, city, state, apply_url)
       select $1, $2, '/job/Geraldton/Nurse_JR' || i, 'Nurse', 'Geraldton', 'Western Australia', 'https://example.com/' || i from generate_series(0, 11) i`,
      [company.id, company.name],
    );
    workdayTowns = Array.from({ length: 12 }, () => "Geraldton");
    for (let nights = 0; nights < 3; nights++) await night();
    assert.equal(await openCount(), 12);
    const { rows } = await client.query("select distinct city, state from jobs where company_id = $1", [company.id]);
    assert.deepEqual(rows, [{ city: "Geraldton", state: "Western Australia" }]);
    workdayTowns = workdayTowns.slice(0, 11);
    await night();
    assert.equal(await jobCount(), 11);
  });

  it("never deletes on a night Workday's list is too long to read whole, leaves the grace for a full one, keeps unsynced jobs until Workday's own limit, and once they're deleted, keeps them the next night", async () => {
    const synced = await syncedAt();
    total = 2_000;
    for (let partialNights = 0; partialNights < 3; partialNights++) await night();
    assert.deepEqual([await jobCount(), await emptiedAt(), await syncedAt()], [11, null, synced]);
    await client.query("update companies set emptied_at = now() where id = $1", [company.id]);
    await night();
    assert.equal(await jobCount(), 11);
    assert.notEqual(await emptiedAt(), null);

    workdayTowns = workdayTowns.map(() => "Epping NSW");
    await night();
    const user = randomUUID();
    const applied = "/job/Epping NSW/Nurse_JR0";
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id) values ($1)", [user]);
    await client.query(
      "insert into job_matches (user_id, job_id, applied_at) select $1, id, now() from jobs where company_id = $2 and board_job_id = $3",
      [user, company.id, applied],
    );
    await client.query("update companies set synced_at = now() - interval '3651 days' where id = $1", [company.id]);
    await deleteUnsyncedJobs(3650, 3660);
    assert.equal(await openCount(), 22);
    await deleteUnsyncedJobs(3650, 3650);
    const { rows } = await client.query("select board_job_id, apply_url from jobs where company_id = $1", [company.id]);
    assert.deepEqual(rows, [{ board_job_id: applied, apply_url: "" }]);
    await night();
    await deleteUnsyncedJobs(3650, 3650);
    assert.equal(await openCount(), 11);
    assert.equal((await client.query("select 1 from job_matches where user_id = $1 and applied_at is not null", [user])).rows.length, 1);
    await client.query("delete from auth.users where id = $1", [user]);
  });
});
