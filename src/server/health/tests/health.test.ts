import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { type Database, useDatabaseForTests } from "../../../database/client.js";
import { settings } from "../../../env/server.js";
import { HEALTH_EMAIL, PREPARE_MATCHES, RECALIBRATE_MATCHING, SYNC_JOBS_QUEUES } from "../../worker/queues.js";
import { healthEmail, sendHealthEmail } from "../health.js";
import { type HealthEmail, readStats } from "../helpers.js";

const stat = (label: string, value: string, red = false) => ({ label, value, red });
const bar = (label: string, percent: number | null, value = percent === null ? "-" : `${percent}%`, red = false) => ({
  ...stat(label, value, red),
  percent,
});
const allGood: HealthEmail = {
  Functions: [bar("Companies synced", 98.2), bar("Resumes", 100), bar("Scoring", 100), bar("Digest", null)],
  Resources: [bar("Database", 59.1), bar("Memory", 58.3), bar("Disk", 31.2)],
  Users: [stat("Total", "190"), stat("New", "46")],
  Jobs: [stat("Live", "17,310"), stat("Added", "412"), stat("Removed", "297")],
  Product: [stat("Applies", "131"), stat("Tailored", "38"), stat("Retrained last night", "No")],
};
const turnRed = (stats: HealthEmail["Functions"]) => stats.map((s) => ({ ...s, red: true }));
const allRed: HealthEmail = { ...allGood, Functions: turnRed(allGood.Functions), Resources: turnRed(allGood.Resources) };
const valueOf = (email: HealthEmail, label: string) =>
  Object.values(email)
    .flat()
    .find((s) => s.label === label)!;

describe("healthEmail", () => {
  it("all good: ✅, no preview, nothing red", () => {
    const { subject, html } = healthEmail(allGood);
    assert.equal(subject, "✅");
    assert.ok(html.includes("<title>✅</title>") && html.includes(">17,310</span>") && html.includes("max-width:600px"));
    assert.ok(!html.includes("#c4231c") && !html.includes("mso-hide:all"));
  });

  it("everything red: ❌, every row's name, bar and value red, the preview names each stat", () => {
    const { subject, html } = healthEmail(allRed);
    assert.equal(subject, "❌");
    assert.equal(html.match(/#c4231c/g)!.length, 20);
    assert.ok(html.includes(">Companies synced, resumes, scoring, digest, database, memory, disk</div>"));
  });

  it("escapes every value", () => {
    const { html } = healthEmail({ Functions: [stat("<b>", `"&<script>`)], Resources: [], Users: [], Jobs: [], Product: [] });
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
    const labels = ["Companies synced", "Resumes", "Scoring", "Digest"];
    for (const [passed, ran, mb, value, red] of [
      [95, 100, 800, "95.0%", false],
      [1999, 2000, 800, "99.9%", false],
      [2000, 2000, 800, "100%", false],
      [0, 0, 800, "-", false],
      [949, 1000, 801, "94.9%", true],
      [0, 9, 801, "0%", true],
    ] as const) {
      useDatabaseForTests({ query: async () => ({ rows: [{ passed, ran, mb }] }) } as unknown as Database);
      const email = await readStats();
      for (const label of labels) assert.deepEqual([valueOf(email, label).value, valueOf(email, label).red], [value, red], label);
      assert.equal(valueOf(email, "Database").red, red);
      assert.equal(valueOf(email, "Retraining")?.value, red ? value : undefined);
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
    assert.ok(Array.isArray(output?.jobs));
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.from, "karthik@applyahead.com.au");
    assert.equal(sent[0]!.to, "karthik@applyahead.com.au");
    assert.equal(sent[0]!.key, "health-2099-03-05");
    assert.ok(sent[0]!.html.includes("<br>Live</td>"));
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
  const finished = (queue: string, hoursAgo: number, state = "completed", output: object | null = null, data: object | null = null) =>
    client.query(
      `insert into pgboss.job (name, state, created_on, started_on, completed_on, output, data)
       values ($1, $2, now() - $3 * interval '1 hour', now() - $3 * interval '1 hour', now() - $3 * interval '1 hour', $4, $5)`,
      [queue, state, hoursAgo, output, data],
    );
  const read = async (label: string) => valueOf(await readStats(), label);

  before(() => client.connect());
  beforeEach(async () => {
    await client.query("begin");
    await client.query("delete from pgboss.job where name = any($1)", [
      [HEALTH_EMAIL, PREPARE_MATCHES, RECALIBRATE_MATCHING, ...Object.values(SYNC_JOBS_QUEUES)],
    ]);
    await client.query(`create temp table jobs on commit drop as
       select ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid as id, 'https://example.com' as apply_url from generate_series(1, 900) n`);
    useDatabaseForTests(client);
  });
  afterEach(async () => {
    useDatabaseForTests(null);
    await client.query("rollback");
  });
  after(() => client.end());

  it("counts the jobs added and removed since the last email, leaving out closed ones", async () => {
    const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
    const changes = async () => (await readStats()).Jobs;
    await finished(HEALTH_EMAIL, 24, "completed", { date: "2099-03-03" });
    assert.deepEqual(await changes(), [stat("Live", "900"), stat("Added", "-"), stat("Removed", "-")]);
    await finished(HEALTH_EMAIL, 24, "completed", { date: "2099-03-04", jobs: Array.from({ length: 890 }, (_, i) => id(i + 1)) });
    await client.query("delete from jobs where id = any($1::uuid[])", [[id(1), id(2)]]);
    await client.query("update jobs set apply_url = '' where id = $1", [id(3)]);
    assert.deepEqual(await changes(), [stat("Live", "897"), stat("Added", "10"), stat("Removed", "3")]);
  });

  it("counts every company, passing only those whose sync finished in the last 24 hours", async () => {
    const label = "Companies synced";
    await client.query("create temp table companies on commit drop as select n as id from generate_series(1, 4) n");
    assert.deepEqual(await read(label), bar(label, 0, "0%", true));
    await finished(SYNC_JOBS_QUEUES.lever, 5, "completed", null, { id: "1" });
    await finished(SYNC_JOBS_QUEUES.ashby, 5, "failed", null, { id: "2" });
    await finished(SYNC_JOBS_QUEUES.ashby, 25, "completed", null, { id: "3" });
    assert.deepEqual(await read(label), bar(label, 25, "25.0%", true));
  });

  it("counts the scoring runs, a waiting retry as not passed", async () => {
    await finished(PREPARE_MATCHES, 1);
    assert.deepEqual(await read("Scoring"), bar("Scoring", 100));
    await finished(PREPARE_MATCHES, 1, "retry");
    assert.deepEqual(await read("Scoring"), bar("Scoring", 50, "50.0%", true));
  });

  it("counts the resumes read, leaving out one still being read", async () => {
    await client.query(`create temp table resumes on commit drop as
       select status as parse_status, now() as uploaded_at from unnest(array['ready', 'parsing']) status`);
    assert.deepEqual(await read("Resumes"), bar("Resumes", 100));
    await client.query("insert into resumes values ('failed', now())");
    assert.deepEqual(await read("Resumes"), bar("Resumes", 50, "50.0%", true));
  });

  it("counts the users the last digest left without theirs, leaving out new users", async () => {
    await client.query("create temp table profiles (id uuid, email_at timestamptz) on commit drop");
    const user = async (emailedHoursAgo: number, joinedDaysAgo: number) => {
      const { rows } = await client.query(
        "insert into auth.users (id, created_at) values (gen_random_uuid(), now() - $1 * interval '1 day') returning id",
        [joinedDaysAgo],
      );
      await client.query("insert into profiles values ($1, now() - $2 * interval '1 hour')", [rows[0].id, emailedHoursAgo]);
    };
    await user(1, 0);
    await user(120, 30);
    assert.deepEqual(await read("Digest"), bar("Digest", null));
    await user(24, 30);
    assert.deepEqual(await read("Digest"), bar("Digest", 100));
    await user(144, 30);
    assert.deepEqual(await read("Digest"), bar("Digest", 50, "50.0%", true));
  });

  it("shows Retraining only after it crashed, and Yes only when a new model was saved", async () => {
    await client.query("create temp table match_models on commit drop as select now() - interval '25 hours' as trained_at");
    await finished(RECALIBRATE_MATCHING, 7);
    assert.equal(await read("Retraining"), undefined);
    assert.deepEqual(await read("Retrained last night"), stat("Retrained last night", "No"));
    await client.query("insert into match_models values (now() - interval '7 hours')");
    assert.deepEqual(await read("Retrained last night"), stat("Retrained last night", "Yes"));
    await client.query("update pgboss.job set state = 'failed' where name = $1", [RECALIBRATE_MATCHING]);
    assert.deepEqual(await read("Retraining"), bar("Retraining", 0, "0%", true));
  });

  it("counts the jobs tailored in the last 24 hours", async () => {
    await client.query(
      "create temp table tailored_jobs on commit drop as select now() - h * interval '1 hour' as at from unnest(array[1, 23, 25]) h",
    );
    assert.deepEqual(await read("Tailored"), stat("Tailored", "2"));
  });

  it("shows ? for a stat that can't be read, red only in a row, and still reads the rest", async () => {
    const query = (sql: string, params: unknown[]) =>
      /job_matches|from resumes/.test(sql) ? Promise.reject(new Error("unreadable")) : client.query(sql, params);
    useDatabaseForTests({ query } as unknown as Database);
    const email = await readStats();
    assert.deepEqual(valueOf(email, "Applies"), stat("Applies", "?"));
    assert.deepEqual(valueOf(email, "Resumes"), bar("Resumes", null, "?", true));
    assert.deepEqual(valueOf(email, "Live"), stat("Live", "900"));
    assert.match(valueOf(email, "Database").value, /^[\d.]+%$/);
  });
});
