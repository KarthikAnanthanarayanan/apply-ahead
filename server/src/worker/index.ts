import { WORKER_BOSS_OPTIONS } from "./queues.js";
import { startBoss, stopOnSignals } from "./boss.js";
import { startScheduledWork } from "./schedule.js";
import { startAdhocWork } from "./adhoc.js";
import { closeDatabasePool } from "../../../database/client.js";

const boss = await startBoss(WORKER_BOSS_OPTIONS);
await startScheduledWork(boss);
await startAdhocWork(boss);
console.log("Worker started");

// For sigterm etc.
stopOnSignals(boss, "pg-boss", {
  after: () => closeDatabasePool().catch((err) => console.error("The database pool did not close cleanly:", err)),
});
