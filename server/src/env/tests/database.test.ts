import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { after, describe, it } from "node:test";
import pg from "pg";
import { runQuery, retrySave } from "../database.js";
import { closeDatabasePool } from "../../../../database/client.js";

const { DATABASE_URL } = process.env;

describe("the database pool", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  after(() => closeDatabasePool());

  it("outlives an idle connection the database drops, and opens another for the next query", async () => {
    const { rows } = await runQuery<{ pid: number }>("select pg_backend_pid() as pid", []);
    const admin = new pg.Client({ connectionString: DATABASE_URL });
    await admin.connect();
    const quiet = console.error;
    console.error = () => {};
    try {
      await admin.query("select pg_terminate_backend($1)", [rows[0]!.pid]);
      await sleep(200); // the dropped connection's error event arrives
    } finally {
      console.error = quiet;
      await admin.end();
    }
    const again = await runQuery<{ one: number }>("select 1 as one", []);
    assert.equal(again.rows[0]!.one, 1);
  });
});

describe("retrySave", () => {
  it("tries a save that threw again after 1s, then 2s, and returns what the next attempt saved", async () => {
    const started = Date.now();
    let attempts = 0;
    const saved = await retrySave(async () => {
      if (++attempts < 3) throw new Error("connection reset");
      return true;
    });
    assert.equal(saved, true);
    assert.ok(Date.now() - started >= 3_000);
  });

  it("gives up after 3 attempts with the last error", async () => {
    let attempts = 0;
    await assert.rejects(
      retrySave(async () => {
        throw new Error(`failure ${++attempts}`);
      }),
      /failure 3/,
    );
    assert.equal(attempts, 3);
  });

  it("doesn't retry a save that worked", async () => {
    let attempts = 0;
    await retrySave(async () => {
      attempts++;
      return null;
    });
    assert.equal(attempts, 1);
  });
});
