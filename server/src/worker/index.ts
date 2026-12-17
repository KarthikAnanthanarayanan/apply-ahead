import { WORKER_BOSS_OPTIONS } from "./queues.js";
import { startBoss, stopOnSignals } from "./boss.js";
import { startScheduledWork } from "./schedule.js";
import { startAdhocWork } from "./adhoc.js";
import { closeDatabasePool } from "../../../database/client.js";

const boss = await startBoss(WORKER_BOSS_OPTIONS);
await startScheduledWork(boss);
await startAdhocWork(boss);

// For sigterm etc.
stopOnSignals(boss, {
  after: () => closeDatabasePool().catch(() => {}),
});
