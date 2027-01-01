import type { Queue } from "pg-boss";
import type { JobBoard } from "../jobBoards/clients/common/types.js";
import { settings } from "../../env/server.js";

// Nightly: dispatch-job-syncs (3am) -> sync-{board}-jobs -> embed-jobs -> cleanse-data, each queued by the one before.
export const DISPATCH_JOB_SYNCS = "dispatch-job-syncs";
export const EMBED_JOBS = "embed-jobs";
export const CLEANSE_DATA = "cleanse-data";
export const PARSE_RESUME = "parse-resume";
export const PREPARE_MATCHES = "prepare-matches";
export const RECALIBRATE_MATCHING = "recalibrate-matching";
export const DISCOVER_COMPANIES = "discover-companies";
export const SEND_DIGESTS = "send-digests";
export const HEALTH_EMAIL = "health-email";

export const SCHEDULE_TIME_ZONE = "Australia/Sydney";
// Not 2am: daylight saving skips it one night a year.
export const SCHEDULES: Record<string, string> = {
  [RECALIBRATE_MATCHING]: "0 1 * * *",
  [DISPATCH_JOB_SYNCS]: "0 3 * * *",
  [EMBED_JOBS]: "0 7 * * *",
  [SEND_DIGESTS]: "0 8 * * *",
  [DISCOVER_COMPANIES]: "0 10 * * 6",
  [HEALTH_EMAIL]: "0 8 * * *",
};

export const SYNC_JOBS_QUEUES: Record<JobBoard, string> = {
  greenhouse: "sync-greenhouse-jobs",
  lever: "sync-lever-jobs",
  ashby: "sync-ashby-jobs",
  workday: "sync-workday-jobs",
  workable: "sync-workable-jobs",
  teamtailor: "sync-teamtailor-jobs",
  bamboohr: "sync-bamboohr-jobs",
  smartrecruiters: "sync-smartrecruiters-jobs",
  rippling: "sync-rippling-jobs",
  jobadder: "sync-jobadder-jobs",
  oracle: "sync-oracle-jobs",
  prosple: "sync-prosple-jobs",
};

const HOUR = 60 * 60;

// A nightly step: one at a time, retried once.
function step(expireInSeconds: number, retryDelay = 15 * 60): Omit<Queue, "name"> {
  return { policy: "exclusive", retryLimit: 1, retryDelay, expireInSeconds };
}

export const QUEUE_SETTINGS: Record<string, Omit<Queue, "name">> = {
  [DISPATCH_JOB_SYNCS]: step(15 * 60),
  ...Object.fromEntries(
    Object.values(SYNC_JOBS_QUEUES).map((queue) => [
      queue,
      {
        ...step(settings.syncJobExpireMinutes * 60, settings.syncJobRetryDelayMinutes * 60),
        policy: "singleton",
        deleteAfterSeconds: settings.syncJobsKeptDays * 24 * HOUR,
      },
    ]),
  ),
  [EMBED_JOBS]: step(2 * HOUR),
  [CLEANSE_DATA]: step(30 * 60),
  [RECALIBRATE_MATCHING]: step(HOUR),
  [DISCOVER_COMPANIES]: step(12 * HOUR, HOUR),
  [SEND_DIGESTS]: { ...step(HOUR), retryLimit: 0 },
  [HEALTH_EMAIL]: step(15 * 60, 5 * 60),
  // A user is waiting: one job a user at a time (stately), and a new one wakes the worker at once (notify).
  [PARSE_RESUME]: { policy: "stately", retryLimit: 2, retryDelay: 20, expireInSeconds: 15 * 60, heartbeatSeconds: 60, notify: true },
  [PREPARE_MATCHES]: {
    policy: "stately",
    retryLimit: 60,
    retryDelay: 10,
    retryDelayMax: 2 * 60,
    retryBackoff: true,
    expireInSeconds: 15 * 60,
    heartbeatSeconds: 60,
    notify: true,
  },
};

// Small pools: Supabase's session pooler lets 15 clients in across every process.
export const WORKER_BOSS_OPTIONS = { useListenNotify: true, max: 3, flowIntervalSeconds: 3600 } as const;
export const API_BOSS_OPTIONS = { max: 2, supervise: false, schedule: false } as const;
export const NOTIFY_POLLING_SECONDS = 30;
export const SCHEDULED_POLLING_SECONDS = 60;
