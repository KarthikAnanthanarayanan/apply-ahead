import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { type Database, useDatabaseForTests } from "../../../database/client.js";
import { settings } from "../../../env/server.js";
import { HEALTH_EMAIL, SEND_DIGESTS, SYNC_JOBS_QUEUES } from "../../worker/queues.js";
import { healthEmail, sendHealthEmail } from "../health.js";
import { type HealthEmail, readStats } from "../helpers.js";

const stat = (label: string, value: string, red = false) => ({ label, value, red });
const allGood: HealthEmail = {
  Failed: [stat("Job boards", "0 of 13"), stat("Resumes", "0 of 48"), stat("Scoring", "0 of 190"), stat("Digest runs", "0 of 1")],
  Used: [stat("Database", "59%"), stat("Memory", "58%"), stat("Disk", "31%")],
  Site: [
    stat("New users", "46"),
    stat("Applies", "131"),
    stat("Tailored", "38"),
    stat("Live jobs", "17,310"),
    stat("Jobs since yesterday", "+115"),
    stat("Hours since full sync", "4"),
  ],
};
const turnRed = (stats: HealthEmail["Failed"]) => stats.map((s) => ({ ...s, red: true }));
const allRed: HealthEmail = { Failed: turnRed(allGood.Failed), Used: turnRed(allGood.Used), Site: turnRed(allGood.Site) };
const valueOf = (email: HealthEmail, label: string) =>
  Object.values(email)
    .flat()
    .find((s) => s.label === label)!;

describe("healthEmail", () => {
  it("all good: ✅, no preview, nothing red", () => {
    const { subject, html } = healthEmail(allGood);
    assert.equal(subject, "✅");
    assert.ok(html.includes("<title>✅</title>") && html.includes(">17,310</td>") && html.includes("max-width:360px"));
    assert.ok(!html.includes("#c02418") && !html.includes("mso-hide:all"));
  });

  it("everything red: ❌, every cell red, the preview names each stat", () => {
    const { subject, html } = healthEmail(allRed);
    assert.equal(subject, "❌");
    assert.equal(html.match(/#c02418/g)!.length, 26);
    assert.ok(
      html.includes(
        ">Job boards, resumes, scoring, digest runs, database, memory, disk, new users, applies, tailored, live jobs, jobs since yesterday, hours since full sync</div>",
      ),
    );
  });

  it("escapes every value", () => {
    const { html } = healthEmail({ Failed: [stat("<b>", `"&<script>`)], Used: [], Site: [] });
    assert.ok(!html.includes("<script>") && !html.includes("<b>") && html.includes("&lt;script&gt;"));
  });
});

describe("each limit, just under and just over", () => {
  afterEach(() => {
    useDatabaseForTests(null);
    delete process.env.HEALTH_DB_LIMIT_MB;
  });

  it("turns red only past its limit", async () => {
    process.env.HEALTH_DB_LIMIT_MB = "1000";
    const under = {
      failing: 0,
      boards: 13,
      failed: 2,
      finished: 10,
      unscored: 0,
      users: 9,
      digests_failed: 0,
      digests: 1,
      mb: 800,
      live: 13_500,
      before: 15_000,
      hours: 26,
    };
    const over = {
      failing: 1,
      boards: 13,
      failed: 3,
      finished: 10,
      unscored: 1,
      users: 9,
      digests_failed: 1,
      digests: 1,
      mb: 801,
      live: 13_499,
      before: 15_000,
      hours: 27,
    };
    const labels = [
      "Job boards",
      "Resumes",
      "Scoring",
      "Digest runs",
      "Database",
      "Live jobs",
      "Jobs since yesterday",
      "Hours since full sync",
    ];
    for (const [row, red] of [
      [under, false],
      [over, true],
      [{ ...under, failed: 0, finished: 0 }, false],
    ] as const) {
      useDatabaseForTests({ query: async () => ({ rows: [row] }) } as unknown as Database);
      const email = await readStats();
      for (const label of labels) assert.equal(valueOf(email, label).red, red, label);
    }
  });
});

describe("readStats and sendHealthEmail", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const day = new Date("2099-03-04T21:00:00Z");
  const realFetch = globalThis.fetch;
  let boss: PgBoss;
  let sent: { from: string; to: string; subject: string; html: string; key: string | null }[];
  before(async () => {
    settings.resendApiKey = "test";
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(String(url), "https://api.resend.com/emails");
      sent.push({ ...JSON.parse(String(init!.body)), key: new Headers(init!.headers).get("Idempotency-Key") });
      return Response.json({ id: "1" });
    }) as typeof fetch;
    boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, max: 2, supervise: false, schedule: false });
    boss.on("error", () => {});
    await boss.start();
    if (!(await boss.getQueue(HEALTH_EMAIL))) await boss.createQueue(HEALTH_EMAIL, { policy: "exclusive" });
    await boss.getDb().executeSql("delete from pgboss.job where name = $1 and output->>'date' like '2099-%'", [HEALTH_EMAIL]);
  });
  beforeEach(() => {
    sent = [];
  });
  after(async () => {
    globalThis.fetch = realFetch;
    settings.resendApiKey = null;
    await boss.getDb().executeSql("delete from pgboss.job where name = $1 and output->>'date' like '2099-%'", [HEALTH_EMAIL]);
    await boss.stop({ graceful: false });
  });

  it("sends from and to karthik, and never twice on one Sydney date", async () => {
    const output = await sendHealthEmail(day);
    assert.equal(output?.date, "2099-03-05");
    assert.equal(typeof output?.live, "number");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.from, "karthik@applyahead.com.au");
    assert.equal(sent[0]!.to, "karthik@applyahead.com.au");
    assert.equal(sent[0]!.key, "health-2099-03-05");
    assert.ok(sent[0]!.html.includes(">Live jobs</td>"));
    await boss.send(HEALTH_EMAIL, {});
    const [job] = await boss.fetch(HEALTH_EMAIL);
    await boss.complete(HEALTH_EMAIL, job!.id, output);
    assert.equal(await sendHealthEmail(new Date("2099-03-05T12:59:00Z")), null);
    assert.equal(sent.length, 1);
    assert.equal((await sendHealthEmail(new Date("2099-03-05T13:00:00Z")))?.date, "2099-03-06");
    assert.equal(sent.length, 2);
  });
});

describe("readStats", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const completed = (queue: string, hoursAgo: number, output: object | null = null) =>
    client.query(
      `insert into pgboss.job (name, state, created_on, started_on, completed_on, output)
       values ($1, 'completed', now() - $2 * interval '1 hour', now() - $2 * interval '1 hour', now() - $2 * interval '1 hour', $3)`,
      [queue, hoursAgo, output],
    );
  const read = async (label: string) => valueOf(await readStats(), label);

  before(() => client.connect());
  beforeEach(async () => {
    await client.query("begin");
    await client.query("delete from pgboss.job where name = any($1)", [[HEALTH_EMAIL, SEND_DIGESTS, ...Object.values(SYNC_JOBS_QUEUES)]]);
    await client.query("create temp table jobs on commit drop as select n as id from generate_series(1, 900) n");
    useDatabaseForTests(client);
  });
  afterEach(async () => {
    useDatabaseForTests(null);
    await client.query("rollback");
  });
  after(() => client.end());

  it("compares live jobs with the last email that was sent, red once they fell by more than 10%", async () => {
    const label = "Jobs since yesterday";
    assert.deepEqual(await read(label), stat(label, "-"));
    await completed(HEALTH_EMAIL, 72, { date: "2099-03-02", live: 785 });
    assert.deepEqual(await read(label), stat(label, "+115"));
    await completed(HEALTH_EMAIL, 48, { date: "2099-03-03", live: 1000 });
    await completed(HEALTH_EMAIL, 24);
    assert.deepEqual(await read(label), stat(label, "-100"));
    await completed(HEALTH_EMAIL, 1, { date: "2099-03-04", live: 1200 });
    assert.deepEqual(await read(label), stat(label, "-300", true));
  });

  it("counts whole hours since the last completed sync job, and shows ? in red without one", async () => {
    const label = "Hours since full sync";
    assert.deepEqual(await read(label), stat(label, "?", true));
    await completed(SYNC_JOBS_QUEUES.lever, 27.5);
    assert.deepEqual(await read(label), stat(label, "27", true));
    await completed(SYNC_JOBS_QUEUES.ashby, 4.5);
    assert.deepEqual(await read(label), stat(label, "4"));
  });

  it("counts the digest runs that failed since yesterday's, leaving out one still running", async () => {
    const label = "Digest runs";
    await completed(SEND_DIGESTS, 26, null);
    assert.deepEqual(await read(label), stat(label, "0 of 0"));
    await completed(SEND_DIGESTS, 24, null);
    assert.deepEqual(await read(label), stat(label, "0 of 1"));
    await client.query("update pgboss.job set state = 'failed' where name = $1", [SEND_DIGESTS]);
    assert.deepEqual(await read(label), stat(label, "1 of 1", true));
    await client.query("update pgboss.job set state = 'active' where name = $1", [SEND_DIGESTS]);
    assert.deepEqual(await read(label), stat(label, "0 of 0"));
  });

  it("counts the jobs tailored in the last 24 hours", async () => {
    await client.query(
      "create temp table tailored_jobs on commit drop as select now() - h * interval '1 hour' as at from unnest(array[1, 23, 25]) h",
    );
    assert.deepEqual(await read("Tailored"), stat("Tailored", "2"));
  });

  it("shows ? in red for a stat that can't be read, and still reads the rest", async () => {
    const query = (sql: string, params: unknown[]) =>
      sql.includes("job_matches") ? Promise.reject(new Error("unreadable")) : client.query(sql, params);
    useDatabaseForTests({ query } as unknown as Database);
    const email = await readStats();
    assert.deepEqual(valueOf(email, "Applies"), stat("Applies", "?", true));
    assert.deepEqual(valueOf(email, "Live jobs"), stat("Live jobs", "900", true));
    assert.match(valueOf(email, "Database").value, /^[\d.]+%$/);
  });
});
