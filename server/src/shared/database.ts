import { setTimeout as sleep } from "node:timers/promises";
import { databasePool } from "../../../database/client.js";

// Runs one statement with the planner told parallel workers cost nothing to start, so it reads a big table with every
// worker the database allows instead of judging the table too small.
export async function queryInParallel<R extends object>(text: string, values: unknown[]): Promise<{ rows: R[] }> {
  const client = await databasePool().connect();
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

export async function runQuery<R extends object>(text: string, values: unknown[]): Promise<{ rows: R[] }> {
  return databasePool().query<R>(text, values);
}

const RETRY_DELAYS_MS = [1_000, 2_000];

// A save that threw is tried twice more, after 1s then 2s; the last attempt's error is thrown.
export async function retrySave<T>(save: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await save();
    } catch (err) {
      if (attempt >= RETRY_DELAYS_MS.length) throw err;
    }
    await sleep(RETRY_DELAYS_MS[attempt]!);
  }
}
