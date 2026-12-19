import { setTimeout as sleep } from "node:timers/promises";
import { requireEnv } from "../env/server.js";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";

const [SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY] = requireEnv("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY");

// Remember the backend key bypasses RLS and never expose to the browser.
export const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// A process's connections at most: the worker's matching runs (up to prepareMatchesConcurrency at once, waiting their
// turn), each its statement and then its saves, and every other query. Production's DATABASE_URL is Supabase's session
// pooler, whose fixed pool every process's connections (these, pg-boss's, the API's LISTEN) share.
export const DATABASE_CONNECTIONS = 6;

let pool: pg.Pool | undefined;
let testDatabase: Database | null = null;

// Where a query in database/queries runs: the pool, or a test's own connection inside the transaction it rolls back.
export type Database = Pick<pg.Pool, "query">;

// The direct connection to the database (DATABASE_URL) every SQL query shares, or the test's own while it has set one.
export function databasePool(): Database {
  return testDatabase ?? openPool();
}

// Every query runs on this test connection, inside the transaction the test rolls back, until null puts the pool back.
export function useDatabaseForTests(db: Database | null): void {
  testDatabase = db;
}

export async function closeDatabasePool(): Promise<void> {
  const closingPool = pool;
  pool = undefined;
  await closingPool?.end();
}

const HEAVY_QUERIES = 3; // at once, of DATABASE_CONNECTIONS: the rest answer everyone else meanwhile
let heavyRunning = 0;
const heavyWaiting: (() => void)[] = [];

// Runs one statement with the planner told parallel workers cost nothing to start, so it reads a big table with every
// worker the database allows instead of judging the table too small. At most HEAVY_QUERIES run at once.
export async function queryInParallel<R extends object>(text: string, values: unknown[]): Promise<pg.QueryResult<R>> {
  if (heavyRunning < HEAVY_QUERIES) heavyRunning++;
  else await new Promise<void>((resolve) => heavyWaiting.push(resolve)); // the one finishing hands over its place
  try {
    return await runInParallel<R>(text, values);
  } finally {
    const next = heavyWaiting.shift();
    if (next) next();
    else heavyRunning--;
  }
}

async function runInParallel<R extends object>(text: string, values: unknown[]): Promise<pg.QueryResult<R>> {
  const client = await openPool().connect();
  let broken = false;
  try {
    await client.query("begin; set local parallel_setup_cost = 0; set local parallel_tuple_cost = 0");
    const result = await client.query<R>(text, values);
    await client.query("commit");
    return result;
  } catch (err) {
    await client.query("rollback").catch(() => (broken = true));
    throw err;
  } finally {
    client.release(broken); // a connection that can't even roll back isn't handed out again
  }
}

// Opened on first use; idle connections don't keep a script running.
function openPool(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({ connectionString: requireEnv("DATABASE_URL")[0], max: DATABASE_CONNECTIONS, allowExitOnIdle: true });
    // An idle connection the pooler or a restart drops is an error event, which would end the process unheard. The pool
    // has already let that connection go; the next query opens another.
    pool.on("error", () => {});
  }
  return pool;
}

const RETRIES = 3;

// Expo backoff for retrying queries safely
export async function retrySave<T>(save: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await save();
    } catch (err) {
      if (attempt >= RETRIES) throw err;
    }
    await sleep(1_000 * 2 ** attempt); // 1s, 2s, 4s
  }
}
