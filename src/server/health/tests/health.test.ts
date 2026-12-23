import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { PgBoss } from "pg-boss";
import { settings } from "../../../env/server.js";
import { HEALTH_EMAIL } from "../../worker/queues.js";
import { type Stat, healthEmail, sendHealthEmail } from "../health.js";
import { type Email, RED, readStats } from "../helpers.js";

const stat = (label: string, value: string, red = false): Stat => ({ label, value, red });
const allGood: [string, Stat[]][] = [
  ["Failed", [stat("Site requests", "0%"), stat("Job boards", "0 of 13"), stat("Resumes", "0 of 48"), stat("Scoring", "0 of 190")]],
  ["Used", [stat("Database", "59%"), stat("Memory", "58%"), stat("Disk", "31%")]],
  [
    "Site",
    [
      stat("New users", "46"),
      stat("Applies", "131"),
      stat("Live jobs", "17,310"),
      stat("Jobs added", "420"),
      stat("Jobs removed", "150"),
      stat("Hours since full sync", "4"),
    ],
  ],
];
const allRed = allGood.map(([title, stats]): [string, Stat[]] => [title, stats.map((s) => ({ ...s, red: true }))]);
const valueOf = (sections: [string, Stat[]][], label: string) => sections.flatMap(([, stats]) => stats).find((s) => s.label === label)!;
const accessLog = (lines: unknown[]) => {
  const file = path.join(tmpdir(), `health-${process.pid}-${Math.random()}.log`);
  writeFileSync(file, lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n"));
  return file;
};
const hit = (uri: string, status: number, ts = Date.now() / 1000) => ({ ts, request: { uri }, status });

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
        ">Site requests, job boards, resumes, scoring, database, memory, disk, new users, applies, live jobs, jobs added, jobs removed, hours since full sync</div>",
      ),
    );
  });

  it("escapes every value", () => {
    const { html } = healthEmail([["Failed", [stat("<b>", `"&<script>`)]]]);
    assert.ok(!html.includes("<script>") && !html.includes("<b>") && html.includes("&lt;script&gt;"));
  });
});

describe("each limit, just under and just over", () => {
  it("turns red only past its limit", () => {
    assert.deepEqual([RED.siteRequests(1), RED.siteRequests(1.01)], [false, true]);
    assert.deepEqual([RED.resumes(2, 10), RED.resumes(3, 10), RED.resumes(0, 0)], [false, true, false]);
    assert.deepEqual([RED.used(80), RED.used(80.1)], [false, true]);
    assert.deepEqual([RED.liveJobs(13_500), RED.liveJobs(13_499)], [false, true]);
    assert.deepEqual([RED.jobsRemoved(100, 1000), RED.jobsRemoved(101, 1000)], [false, true]);
    assert.deepEqual([RED.hoursSinceSync(26), RED.hoursSinceSync(27)], [false, true]);
  });
});

describe("readStats and sendHealthEmail", { skip: !process.env.DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const day = new Date("2099-03-04T21:00:00Z");
  const realFetch = globalThis.fetch;
  let boss: PgBoss;
  let sent: (Email & { key: string | null })[];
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
    delete process.env.HEALTH_EMAIL_ENABLED;
    delete process.env.HEALTH_ACCESS_LOG;
  });

  it("counts our own API's 5xx in the last 24 hours, leaving out /health, other pages, older lines and broken lines", async () => {
    const old = Date.now() / 1000 - 25 * 60 * 60;
    process.env.HEALTH_ACCESS_LOG = accessLog([
      hit("/api/jobs/more", 200),
      hit("/api/jobs/more?q=x", 502),
      hit("/api/health", 500),
      hit("/health", 500),
      hit("/", 500),
      hit("/api/stats", 500, old),
      "{not json",
    ]);
    assert.deepEqual(valueOf(await readStats(), "Site requests"), stat("Site requests", "50%", true));
    process.env.HEALTH_ACCESS_LOG = accessLog([hit("/api/stats", 500), ...Array.from({ length: 99 }, () => hit("/api/stats", 200))]);
    assert.deepEqual(valueOf(await readStats(), "Site requests"), stat("Site requests", "1%"));
  });

  it("shows ? in red for a missing access log, and still reads the rest", async () => {
    process.env.HEALTH_ACCESS_LOG = path.join(tmpdir(), "no-such-access.log");
    const sections = await readStats();
    assert.deepEqual(valueOf(sections, "Site requests"), stat("Site requests", "?", true));
    assert.match(valueOf(sections, "Live jobs").value, /^[\d,]+$/);
    assert.match(valueOf(sections, "Database").value, /^[\d.]+%$/);
  });

  it("with no users yet: nothing new, no resumes, no requests, and none of it red", async () => {
    process.env.HEALTH_ACCESS_LOG = accessLog([]);
    const sections = await readStats(new Date("2000-01-01T00:00:00Z"));
    for (const [label, value] of [
      ["New users", "0"],
      ["Applies", "0"],
      ["Resumes", "0 of 0"],
      ["Site requests", "0%"],
    ])
      assert.deepEqual(valueOf(sections, label), stat(label, value));
  });

  it("is switched off by default and sends nothing", async () => {
    delete process.env.HEALTH_EMAIL_ENABLED;
    assert.equal(await sendHealthEmail(day), null);
    assert.equal(sent.length, 0);
  });

  it("sends from and to karthik, with one stat that can't be read, and never twice on one Sydney date", async () => {
    process.env.HEALTH_EMAIL_ENABLED = "true";
    delete process.env.HEALTH_ACCESS_LOG;
    const output = await sendHealthEmail(day);
    assert.equal(output?.date, "2099-03-05");
    assert.equal(typeof output?.live, "number");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.from, "karthik@applyahead.com.au");
    assert.equal(sent[0]!.to, "karthik@applyahead.com.au");
    assert.equal(sent[0]!.subject, "❌");
    assert.equal(sent[0]!.key, "health-2099-03-05");
    assert.ok(sent[0]!.html.includes(">?</td>"));
    await boss.send(HEALTH_EMAIL, {});
    const [job] = await boss.fetch(HEALTH_EMAIL);
    await boss.complete(HEALTH_EMAIL, job!.id, output);
    assert.equal(await sendHealthEmail(new Date("2099-03-05T12:59:00Z")), null);
    assert.equal(sent.length, 1);
    assert.equal((await sendHealthEmail(new Date("2099-03-05T13:00:00Z")))?.date, "2099-03-06");
    assert.equal(sent.length, 2);
  });
});
