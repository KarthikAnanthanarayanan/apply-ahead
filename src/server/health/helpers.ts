import { open, statfs } from "node:fs/promises";
import { freemem, totalmem } from "node:os";
import { databasePool } from "../../database/client.js";
import { settings } from "../../env/server.js";
import { request } from "../jobBoards/clients/common/http.js";
import { CLEANSE_DATA, DISPATCH_JOB_SYNCS, HEALTH_EMAIL, PREPARE_MATCHES, SYNC_JOBS_QUEUES } from "../worker/queues.js";
import type { Stat } from "./health.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export type Email = { from: string; to: string; subject: string; html: string };

let memoryPeak = 0;
export const sampleMemory = () => (memoryPeak = Math.max(memoryPeak, 100 * (1 - freemem() / totalmem())));
export const resetMemory = () => (memoryPeak = 0);
setInterval(sampleMemory, 60_000).unref();

// when should it show up as a problem
export const RED = {
  siteRequests: (share: number) => share > 1,
  resumes: (failed: number, finished: number) => failed > 0.2 * finished,
  used: (share: number) => share > 80,
  liveJobs: (live: number) => live < 13_500,
  jobsRemoved: (removed: number, before: number) => removed > 0.1 * before,
  hoursSinceSync: (hours: number) => hours > 26,
};

export const row = async (sql: string, params: unknown[] = []) => (await databasePool().query(sql, params)).rows[0];
const percent = (value: number) => `${Number(value.toFixed(1))}%`;
const used = (value: number): [string, boolean] => [percent(value), RED.used(value)];
const number = (n: number) => n.toLocaleString("en-AU");
const ofTotal = (x: number, y: number, red: boolean): [string, boolean] => [`${x} of ${y}`, red];

async function siteRequests(since: Date): Promise<[string, boolean]> {
  let all = 0;
  let failed = 0;
  const file = await open(process.env.HEALTH_ACCESS_LOG ?? "");
  for await (const line of file.readLines()) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const path = String(entry.request?.uri ?? "").split("?")[0]!;
    const at = typeof entry.ts === "number" ? entry.ts * 1000 : Date.parse(entry.ts);
    if (!path.startsWith("/api/") || path.endsWith("/health") || !(at > since.getTime())) continue;
    all++;
    if (entry.status >= 500) failed++;
  }
  const share = all ? (100 * failed) / all : 0;
  return [percent(share), RED.siteRequests(share)];
}

const lastSync = (now: Date) =>
  row(
    `with done as (select completed_on from pgboss.job where name = $1 and state = 'completed' and completed_on <= $4 order by completed_on desc limit 1),
          started as (select max(created_on) as at from pgboss.job where name = $2 and created_on < (select completed_on from done))
     select extract(epoch from $4 - max(completed_on)) / 3600 as hours, (select count(*)::int from jobs) as live,
            (select count(*)::int from jobs where changed_at > (select at from started)) as added,
            (select (output->>'live')::int from pgboss.job where name = $5 and state = 'completed' and completed_on <= $4 order by completed_on desc limit 1) as before
     from pgboss.job where name = any($3) and created_on between (select at from started) and (select completed_on from done)`,
    [CLEANSE_DATA, DISPATCH_JOB_SYNCS, Object.values(SYNC_JOBS_QUEUES), now, HEALTH_EMAIL],
  ).then((sync) => (sync.hours === null ? Promise.reject(new Error("no finished sync")) : sync));

export async function readStats(now = new Date()): Promise<[string, Stat[]][]> {
  const since = new Date(now.getTime() - DAY_MS);
  const sync = lastSync(now);
  sync.catch(() => {});
  const counted = (sql: string) => async (): Promise<[string, boolean]> => [number((await row(sql, [since, now])).n), false];
  const sections: [string, [string, () => Promise<[string, boolean]>][]][] = [
    [
      "Failed",
      [
        ["Site requests", () => siteRequests(since)],
        [
          "Job boards",
          async () => {
            const r = await row(`select count(*) filter (where failing)::int as x, count(*)::int as y
                               from (select count(*) filter (where fetch_failures > 0) > count(*) / 2.0 as failing from companies group by job_board) boards`);
            return ofTotal(r.x, r.y, r.x > 0);
          },
        ],
        [
          "Resumes",
          async () => {
            const r = await row(
              `select count(*) filter (where parse_status = 'failed')::int as x, count(*) filter (where parse_status <> 'parsing')::int as y
                               from resumes where uploaded_at > $1 and uploaded_at <= $2`,
              [since, now],
            );
            return ofTotal(r.x, r.y, RED.resumes(r.x, r.y));
          },
        ],
        [
          "Scoring",
          async () => {
            const r = await row(
              `select count(*) filter (where scored_at is null and not exists (select 1 from pgboss.job j where j.name = $1
                                 and j.singleton_key = 'user:' || p.id and j.created_on > $2::timestamptz - interval '1 hour'))::int as x, count(*)::int as y
                               from profiles p where cardinality(wanted_roles) > 0`,
              [PREPARE_MATCHES, now],
            );
            return ofTotal(r.x, r.y, r.x > 0);
          },
        ],
      ],
    ],
    [
      "Used",
      [
        [
          "Database",
          async () =>
            used(
              (100 * (await row("select pg_database_size(current_database())::float8 as b")).b) /
                1024 ** 2 /
                (Number(process.env.HEALTH_DB_LIMIT_MB) || 500),
            ),
        ],
        ["Memory", async () => used(sampleMemory())],
        ["Disk", async () => used((({ bavail, blocks }) => 100 * (1 - bavail / blocks))(await statfs("/")))],
      ],
    ],
    [
      "Site",
      [
        ["New users", counted("select count(*)::int as n from auth.users where created_at > $1 and created_at <= $2")],
        ["Applies", counted("select count(*)::int as n from job_matches where applied_at > $1 and applied_at <= $2")],
        ["Live jobs", async () => ((n) => [number(n), RED.liveJobs(n)])((await row("select count(*)::int as n from jobs")).n)],
        ["Jobs added", async () => [number((await sync).added), false]],
        [
          "Jobs removed",
          async () => {
            const s = await sync;
            if (s.before === null) throw new Error("no earlier email");
            const removed = Math.max(0, s.before - s.live);
            return [number(removed), RED.jobsRemoved(removed, s.before)];
          },
        ],
        ["Hours since full sync", async () => ((h) => [number(h), RED.hoursSinceSync(h)])(Math.floor((await sync).hours))],
      ],
    ],
  ];
  return Promise.all(
    sections.map(async ([title, stats]) => [
      title,
      await Promise.all(
        stats.map(([label, read]) =>
          read().then(
            ([value, red]) => ({ label, value, red }),
            () => ({ label, value: "?", red: true }),
          ),
        ),
      ),
    ]),
  );
}

export async function sendWithResend(email: Email, date: string): Promise<void> {
  if (settings.resendApiKey === null) return console.log(`Health email, logged instead of sent: ${email.subject}`);
  const sent = await request("https://api.resend.com/emails", email, {
    Authorization: `Bearer ${settings.resendApiKey}`,
    "Idempotency-Key": `health-${date}`,
  });
  if (!sent.ok) throw new Error(`Resend: ${sent.reason}`);
}
