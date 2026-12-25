import { statfs } from "node:fs/promises";
import { freemem, totalmem } from "node:os";
import { databasePool } from "../../database/client.js";
import { HEALTH_EMAIL, SEND_DIGESTS, SYNC_JOBS_QUEUES } from "../worker/queues.js";

type Stat = { label: string; value: string; red: boolean };
export type HealthEmail = {
  Failed: Stat[];
  Used: Stat[];
  Site: Stat[];
};

// every minute while the server is running, check memory and keep the highest %
let memoryPeak = 0;
export const sampleMemory = () => (memoryPeak = Math.max(memoryPeak, 100 * (1 - freemem() / totalmem())));
export const resetMemory = () => (memoryPeak = 0);
setInterval(sampleMemory, 60_000).unref();

// amoutn of job boards failed as of last night's sync
async function jobBoards() {
  const result = await databasePool().query(
    `select count(*) filter (where failing)::int as failing, count(*)::int as boards
     from (select count(*) filter (where fetch_failures > 0) > count(*) / 2.0 as failing from companies group by job_board) boards`,
  );
  const count = result.rows[0];
  return { value: `${count.failing} of ${count.boards}`, red: count.failing > 0 };
}

// amoutn of failed resumes in last 24 hours
async function resumes() {
  const result = await databasePool().query(
    `select count(*) filter (where parse_status = 'failed')::int as failed, count(*) filter (where parse_status <> 'parsing')::int as finished
     from resumes where uploaded_at > now() - interval '24 hours'`,
  );
  const count = result.rows[0];
  return { value: `${count.failed} of ${count.finished}`, red: count.failed > 0.2 * count.finished };
}

// users that weren't scored_at
async function scoring() {
  const result = await databasePool().query(
    `select count(*) filter (where scored_at is null)::int as unscored, count(*)::int as users
     from profiles where cardinality(wanted_roles) > 0`,
  );
  const count = result.rows[0];
  return { value: `${count.unscored} of ${count.users}`, red: count.unscored > 0 };
}

async function digestRuns() {
  const result = await databasePool().query(
    `select count(*) filter (where state = 'failed')::int as digests_failed, count(*)::int as digests
     from pgboss.job where name = $1 and state in ('completed', 'failed') and created_on > now() - interval '25 hours'`,
    [SEND_DIGESTS],
  );
  const count = result.rows[0];
  return { value: `${count.digests_failed} of ${count.digests}`, red: count.digests_failed > 0 };
}

// storage / total storage for db capacity
async function database() {
  const result = await databasePool().query("select pg_database_size(current_database())::float8 / 1024 ^ 2 as mb");
  const used = (100 * result.rows[0].mb) / (Number(process.env.HEALTH_DB_LIMIT_MB) || 500);
  return { value: `${Number(used.toFixed(1))}%`, red: used > 80 };
}

// uses file level function to get meory / total memory used
async function memory() {
  const used = sampleMemory();
  return { value: `${Number(used.toFixed(1))}%`, red: used > 80 };
}

// code, files etc. / total allocated by server
async function disk() {
  const space = await statfs("/");
  const used = 100 * (1 - space.bavail / space.blocks);
  return { value: `${Number(used.toFixed(1))}%`, red: used > 80 };
}

// how many users per last 24 hrs
async function newUsers() {
  const result = await databasePool().query(
    "select count(*)::int as new_users from auth.users where created_at > now() - interval '24 hours'",
  );
  return { value: result.rows[0].new_users.toLocaleString("en-AU"), red: false };
}

// how many applies per last 24 hrs
async function applies() {
  const result = await databasePool().query(
    "select count(*)::int as applies from job_matches where applied_at > now() - interval '24 hours'",
  );
  return { value: result.rows[0].applies.toLocaleString("en-AU"), red: false };
}

// how many tailored per last 24 hrs
async function tailored() {
  const result = await databasePool().query("select count(*)::int as tailored from tailored_jobs where at > now() - interval '24 hours'");
  return { value: result.rows[0].tailored.toLocaleString("en-AU"), red: false };
}

// amount of jobs stored total
async function liveJobs() {
  const result = await databasePool().query("select count(*)::int as live from jobs");
  const live = result.rows[0].live;
  return { value: live.toLocaleString("en-AU"), red: live < 13_500 };
}

// amount of jobs that came in yesterday
async function jobsSinceYesterday() {
  const result = await databasePool().query(
    `select (select count(*)::int from jobs) as live,
            (select (output->>'live')::int from pgboss.job where name = $1 and state = 'completed' and output->>'live' is not null
             order by completed_on desc limit 1) as before`,
    [HEALTH_EMAIL],
  );
  const jobs = result.rows[0];
  if (jobs.before === null) return { value: "-", red: false };

  const change = jobs.live - jobs.before;
  return { value: change.toLocaleString("en-AU", { signDisplay: "exceptZero" }), red: change < -0.1 * jobs.before };
}

// number of hours since sync
async function hoursSinceSync() {
  const result = await databasePool().query(
    "select floor(extract(epoch from now() - max(completed_on)) / 3600)::int as hours from pgboss.job where name = any($1) and state = 'completed'",
    [Object.values(SYNC_JOBS_QUEUES)],
  );
  const hours = result.rows[0].hours;
  if (hours === null) throw new Error("no finished sync");
  return { value: hours.toLocaleString("en-AU"), red: hours > 26 };
}

// gets stats and returns
async function read(label: string, getStat: () => Promise<{ value: string; red: boolean }>) {
  try {
    return { label, ...(await getStat()) };
  } catch (err) {
    console.error(`Health email: ${label} failed`, err);
    return { label, value: "?", red: true }; // show red if stat cannot be fetched as that part could be broken
  }
}

// {
//   Failed: [
//     { label: "Job boards", value: "0 of 13", red: false },
//     { label: "Resumes", value: "3 of 8", red: true },
//     { label: "Scoring", value: "0 of 61", red: false },
//   ],
//   Used: [
//     { label: "Database", value: "42%", red: false },
//     { label: "Memory", value: "71%", red: false },
//     { label: "Disk", value: "38%", red: false },
//   ],
//   Site: [
//     { label: "New users", value: "4", red: false },
//     { label: "Applies", value: "12", red: false },
//     { label: "Tailored", value: "7", red: false },
//     { label: "Live jobs", value: "17,155", red: false },
//     { label: "Jobs since yesterday", value: "+115", red: false },
//     { label: "Hours since full sync", value: "4", red: false },
//   ],
// }
export async function readStats(): Promise<HealthEmail> {
  return {
    Failed: [
      await read("Job boards", jobBoards),
      await read("Resumes", resumes),
      await read("Scoring", scoring),
      await read("Digest runs", digestRuns),
    ],
    Used: [await read("Database", database), await read("Memory", memory), await read("Disk", disk)],
    Site: [
      await read("New users", newUsers),
      await read("Applies", applies),
      await read("Tailored", tailored),
      await read("Live jobs", liveJobs),
      await read("Jobs since yesterday", jobsSinceYesterday),
      await read("Hours since full sync", hoursSinceSync),
    ],
  };
}
