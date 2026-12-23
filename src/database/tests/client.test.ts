import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { after, describe, it } from "node:test";
import pg from "pg";
import { closeDatabasePool, databasePool, queryInParallel, retrySave } from "../client.js";

const { DATABASE_URL } = process.env;

describe("the database pool", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  after(() => closeDatabasePool());

  it("outlives an idle connection the database drops, and opens another for the next query", async () => {
    const { rows } = await databasePool().query<{ pid: number }>("select pg_backend_pid() as pid", []);
    const admin = new pg.Client({ connectionString: DATABASE_URL });
    await admin.connect();
    try {
      await admin.query("select pg_terminate_backend($1)", [rows[0]!.pid]);
      await sleep(200); // the dropped connection's error event arrives
    } finally {
      await admin.end();
    }
    const again = await databasePool().query<{ one: number }>("select 1 as one", []);
    assert.equal(again.rows[0]!.one, 1);
  });
});

describe("queryInParallel", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  after(() => closeDatabasePool());

  it("leaves connections for quick queries however many heavy ones are waiting", async () => {
    const heavy = Array.from({ length: 8 }, () => queryInParallel("select pg_sleep(0.5)", []));
    await sleep(100);
    const started = Date.now();
    await databasePool().query("select 1", []);
    assert.ok(Date.now() - started < 300, `waited ${Date.now() - started}ms`);
    assert.equal((await Promise.all(heavy)).length, 8);
  });

  it("rejects a heavy query whose connection the database drops, without ending the process, and runs the next one", async () => {
    await closeDatabasePool();
    const admin = new pg.Client({ connectionString: DATABASE_URL });
    await admin.connect();
    const heavy = assert.rejects(queryInParallel("select pg_sleep(5) as dropped_heavy", []));
    await sleep(300);
    await admin.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where query like '%dropped_heavy%' and pid <> pg_backend_pid()",
    );
    await admin.end();
    await heavy;
    await sleep(200);
    assert.deepEqual((await queryInParallel("select 1 as one", [])).rows, [{ one: 1 }]);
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

  it("gives up after 4 attempts with the last error", async () => {
    let attempts = 0;
    await assert.rejects(
      retrySave(async () => {
        throw new Error(`failure ${++attempts}`);
      }),
      /failure 4/,
    );
    assert.equal(attempts, 4);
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
