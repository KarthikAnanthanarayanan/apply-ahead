import { statfs } from "node:fs/promises";
import { freemem, totalmem } from "node:os";
import { databasePool } from "../../database/client.js";
import { HEALTH_EMAIL, PREPARE_MATCHES, SYNC_JOBS_QUEUES } from "../worker/queues.js";
import type { Stat } from "./health.js";

export type Email = { from: string; to: string; subject: string; html: string };

// every minute while the server is running, check memory and keep the highest %
let memoryPeak = 0;
export const sampleMemory = () => (memoryPeak = Math.max(memoryPeak, 100 * (1 - freemem() / totalmem())));
export const resetMemory = () => (memoryPeak = 0);
setInterval(sampleMemory, 60_000).unref();

// when should it show up as a problem
export const RED = {
  resumes: (failed: number, finished: number) => failed > 0.2 * finished,
  used: (share: number) => share > 80,
  liveJobs: (live: number) => live < 13_500,
  jobsSinceYesterday: (change: number, before: number) => change < -0.1 * before,
  hoursSinceSync: (hours: number) => hours > 26,
};

// helper functions (running queries, getting % etc.)
export const row = async (sql: string, params: unknown[] = []) => (await databasePool().query(sql, params)).rows[0];
const percent = (value: number) => `${Number(value.toFixed(1))}%`;
const used = (value: number): [string, boolean] => [percent(value), RED.used(value)];
const number = (n: number) => n.toLocaleString("en-AU");
const counted = async (sql: string): Promise<[string, boolean]> => [number((await row(sql)).n), false];
const ofTotal = async (red: (x: number, y: number) => boolean, sql: string, params: unknown[] = []): Promise<[string, boolean]> => {
  const { x, y } = await row(sql, params);
  return [`${x} of ${y}`, red(x, y)];
};

async function liveJobs(): Promise<[string, boolean]> {
  const { live } = await row("select count(*)::int as live from jobs");
  return [number(live), RED.liveJobs(live)];
}

async function jobsSinceYesterday(): Promise<[string, boolean]> {
  const { live, before } = await row(
    `select (select count(*)::int from jobs) as live,
            (select (output->>'live')::int from pgboss.job where name = $1 and state = 'completed' and output->>'live' is not null
             order by completed_on desc limit 1) as before`,
    [HEALTH_EMAIL],
  );
  if (before === null) return ["-", false];
  const change = live - before;
  return [change.toLocaleString("en-AU", { signDisplay: "exceptZero" }), RED.jobsSinceYesterday(change, before)];
}

async function hoursSinceSync(): Promise<[string, boolean]> {
  const { hours } = await row(
    "select floor(extract(epoch from now() - max(completed_on)) / 3600)::int as hours from pgboss.job where name = any($1) and state = 'completed'",
    [Object.values(SYNC_JOBS_QUEUES)],
  );
  if (hours === null) throw new Error("no finished sync");
  return [number(hours), RED.hoursSinceSync(hours)];
}

async function database(): Promise<[string, boolean]> {
  const { mb } = await row("select pg_database_size(current_database())::float8 / 1024 ^ 2 as mb");
  return used((100 * mb) / (Number(process.env.HEALTH_DB_LIMIT_MB) || 500));
}

async function disk(): Promise<[string, boolean]> {
  const { bavail, blocks } = await statfs("/");
  return used(100 * (1 - bavail / blocks));
}

const jobBoards = () =>
  ofTotal(
    (failing) => failing > 0,
    `select count(*) filter (where failing)::int as x, count(*)::int as y
     from (select count(*) filter (where fetch_failures > 0) > count(*) / 2.0 as failing from companies group by job_board) boards`,
  );

const resumes = () =>
  ofTotal(
    RED.resumes,
    `select count(*) filter (where parse_status = 'failed')::int as x, count(*) filter (where parse_status <> 'parsing')::int as y
     from resumes where uploaded_at > now() - interval '24 hours'`,
  );

const scoring = () =>
  ofTotal(
    (unscored) => unscored > 0,
    `select count(*) filter (where scored_at is null and not exists (select 1 from pgboss.job j where j.name = $1
       and j.singleton_key = 'user:' || p.id and j.created_on > now() - interval '1 hour'))::int as x, count(*)::int as y
     from profiles p where cardinality(wanted_roles) > 0`,
    [PREPARE_MATCHES],
  );

const newUsers = () => counted("select count(*)::int as n from auth.users where created_at > now() - interval '24 hours'");
const applies = () => counted("select count(*)::int as n from job_matches where applied_at > now() - interval '24 hours'");
const memory = async () => used(sampleMemory());

const SECTIONS: Record<string, Record<string, () => Promise<[string, boolean]>>> = {
  Failed: { "Job boards": jobBoards, Resumes: resumes, Scoring: scoring },
  Used: { Database: database, Memory: memory, Disk: disk },
  Site: {
    "New users": newUsers,
    Applies: applies,
    "Live jobs": liveJobs,
    "Jobs since yesterday": jobsSinceYesterday,
    "Hours since full sync": hoursSinceSync,
  },
};

export function readStats(): Promise<[string, Stat[]][]> {
  return Promise.all(
    Object.entries(SECTIONS).map(
      async ([title, stats]): Promise<[string, Stat[]]> => [
        title,
        await Promise.all(
          Object.entries(stats).map(([label, read]) =>
            read().then(
              ([value, red]) => ({ label, value, red }),
              () => ({ label, value: "?", red: true }),
            ),
          ),
        ),
      ],
    ),
  );
}
