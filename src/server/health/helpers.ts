import { statfs } from "node:fs/promises";
import { freemem, totalmem } from "node:os";
import { databasePool } from "../../database/client.js";
import { HEALTH_EMAIL, PREPARE_MATCHES, RECALIBRATE_MATCHING, SYNC_JOBS_QUEUES } from "../worker/queues.js";

type Stat = { label: string; value: string; red: boolean; percent?: number | null };
export type HealthEmail = {
  Functions: Stat[];
  Resources: Stat[];
  Users: Stat[];
  Jobs: Stat[];
  Product: Stat[];
};

// every minute while the server is running, check memory and keep the highest %
let memoryPeak = 0;
export const sampleMemory = () => (memoryPeak = Math.max(memoryPeak, 100 * (1 - freemem() / totalmem())));
export const resetMemory = () => (memoryPeak = 0);
setInterval(sampleMemory, 60_000).unref();

function percentText(percent: number | null) {
  if (percent === null) return "-";
  if (percent === 0 || percent === 100) return `${percent}%`;
  return `${(Math.floor(percent * 10) / 10).toFixed(1)}%`;
}

function passedStat(count: { passed: number; ran: number }) {
  const percent = count.ran ? (100 * count.passed) / count.ran : null;
  return { value: percentText(percent), red: percent !== null && percent < 95, percent };
}

function usedStat(percent: number) {
  return { value: percentText(percent), red: percent > 80, percent };
}

function numberStat(count: number | null) {
  return { value: count?.toLocaleString("en-AU") ?? "-", red: false };
}

async function companiesSynced() {
  const result = await databasePool().query(
    `select count(*) filter (where id::text in (
              select data->>'id' from pgboss.job
              where name = any($1) and state = 'completed' and created_on > now() - interval '24 hours'))::int as passed,
            count(*)::int as ran
     from companies`,
    [Object.values(SYNC_JOBS_QUEUES)],
  );
  return passedStat(result.rows[0]);
}

// amoutn of failed resumes in last 24 hours
async function resumes() {
  const result = await databasePool().query(
    `select count(*) filter (where parse_status = 'parsed')::int as passed, count(*) filter (where parse_status <> 'parsing')::int as ran
     from resumes where uploaded_at > now() - interval '24 hours'`,
  );
  return passedStat(result.rows[0]);
}

async function scoring() {
  const result = await databasePool().query(
    `select count(*) filter (where state = 'completed')::int as passed, count(*)::int as ran
     from pgboss.job where name = $1 and state in ('completed', 'failed', 'retry') and created_on > now() - interval '24 hours'`,
    [PREPARE_MATCHES],
  );
  return passedStat(result.rows[0]);
}

async function digests() {
  const result = await databasePool().query(
    `select count(*) filter (where p.email_at > now() - interval '25 hours')::int as passed, count(*)::int as ran
     from profiles p join auth.users u on u.id = p.id
     where u.created_at < now() - interval '4 days'
       and (p.email_at > now() - interval '25 hours' or p.email_at < now() - interval '5 days 1 hour')`,
  );
  return passedStat(result.rows[0]);
}

async function retraining() {
  const result = await databasePool().query(
    `select count(*) filter (where state = 'completed')::int as passed, count(*)::int as ran
     from pgboss.job where name = $1 and state in ('completed', 'failed') and created_on > now() - interval '24 hours'`,
    [RECALIBRATE_MATCHING],
  );
  return passedStat(result.rows[0]);
}

// storage / total storage for db capacity
async function database() {
  const result = await databasePool().query("select pg_database_size(current_database())::float8 / 1024 ^ 2 as mb");
  const used = (100 * result.rows[0].mb) / (Number(process.env.HEALTH_DB_LIMIT_MB) || 500);
  return usedStat(used);
}

// uses file level function to get meory / total memory used
async function memory() {
  const used = sampleMemory();
  return usedStat(used);
}

// code, files etc. / total allocated by server
async function disk() {
  const space = await statfs("/");
  const used = 100 * (1 - space.bavail / space.blocks);
  return usedStat(used);
}

async function totalUsers() {
  const result = await databasePool().query("select count(*)::int as total from auth.users");
  return numberStat(result.rows[0].total);
}

// how many users per last 24 hrs
async function newUsers() {
  const result = await databasePool().query(
    "select count(*)::int as new_users from auth.users where created_at > now() - interval '24 hours'",
  );
  return numberStat(result.rows[0].new_users);
}

// how many applies per last 24 hrs
async function applies() {
  const result = await databasePool().query(
    "select count(*)::int as applies from job_matches where applied_at > now() - interval '24 hours'",
  );
  return numberStat(result.rows[0].applies);
}

// how many tailored per last 24 hrs
async function tailored() {
  const result = await databasePool().query("select count(*)::int as tailored from tailored_jobs where at > now() - interval '24 hours'");
  return numberStat(result.rows[0].tailored);
}

async function liveJobs() {
  const result = await databasePool().query("select count(*)::int as live from jobs where apply_url is distinct from ''");
  return numberStat(result.rows[0].live);
}

async function changedJobs() {
  const result = await databasePool().query(
    `with before as (
       select output->'jobs' as jobs from pgboss.job
       where name = $1 and state = 'completed' and output ? 'jobs' and created_on > now() - interval '26 hours'
       order by completed_on desc limit 1
     ), old as (select jsonb_array_elements_text(jobs)::uuid as id from before),
     open as (select id from jobs where apply_url is distinct from '')
     select case when exists (select 1 from before) then (select count(*)::int from open where id not in (select id from old)) end as added,
            case when exists (select 1 from before) then (select count(*)::int from old where id not in (select id from open)) end as removed`,
    [HEALTH_EMAIL],
  );
  return result.rows[0];
}

async function retrained() {
  const result = await databasePool().query(
    "select exists (select 1 from match_models where trained_at > now() - interval '24 hours') as retrained",
  );
  return { value: result.rows[0].retrained ? "Yes" : "No", red: false };
}

// gets stats and returns
async function read(label: string, getStat: () => Promise<Omit<Stat, "label">>): Promise<Stat> {
  try {
    return { label, ...(await getStat()) };
  } catch (err) {
    console.error(`Health email: ${label} failed`, err);
    return { label, value: "?", red: true, percent: null }; // show red if stat cannot be fetched as that part could be broken
  }
}

async function readNumber(label: string, getStat: () => Promise<Omit<Stat, "label">>): Promise<Stat> {
  const { value } = await read(label, getStat);
  return { label, value, red: false };
}

export async function readStats(): Promise<HealthEmail> {
  const retrainingRow = await read("Retraining", retraining);
  return {
    Functions: [
      await read("Companies synced", companiesSynced),
      await read("Resumes", resumes),
      await read("Scoring", scoring),
      await read("Digest", digests),
      ...(retrainingRow.red ? [retrainingRow] : []),
    ],
    Resources: [await read("Database", database), await read("Memory", memory), await read("Disk", disk)],
    Users: [await readNumber("Total", totalUsers), await readNumber("New", newUsers)],
    Jobs: [
      await readNumber("Live", liveJobs),
      await readNumber("Added", async () => numberStat((await changedJobs()).added)),
      await readNumber("Removed", async () => numberStat((await changedJobs()).removed)),
    ],
    Product: [
      await readNumber("Applies", applies),
      await readNumber("Tailored", tailored),
      await readNumber("Retrained last night", retrained),
    ],
  };
}
