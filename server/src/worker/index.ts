import type { JobBoard } from "../jobBoards/clients/common/types.js";
import { syncConcurrency, withBoardTurn } from "../jobBoards/clients/common/concurrency.js";
import { ingestCompany, type Company } from "../jobBoards/ingest/ingestJobs.js";
import { deleteCompaniesWithFetchFailures, loadCompanies } from "../../../database/queries/companies.js";
import { embedJobContents, embedJobSummaries, embedTitles } from "../matching/embedding/embedAndSave.js";
import { deleteFeedbackBefore } from "../../../database/queries/feedback.js";
import { discoverCompanies } from "../jobBoards/discovery/discoverCompanies.js";
import { scoreAndTell } from "../matching/scoring/scoringEvents.js";
import { fillMissingSummaries } from "../matching/scoring/prepareScoring.js";
import { retrainFromUsers } from "../matching/training/retrainFromUsers.js";
import { parseResume } from "../matching/profile/parseResume.js";
import { readers } from "../matching/profile/extractText.js";
import type { ParseResumeData } from "../matching/profile/resumes.js";
import {
  CLEANSE_DATA,
  DISCOVER_COMPANIES,
  DISPATCH_JOB_SYNCS,
  EMBED_JOBS,
  NOTIFY_POLLING_SECONDS,
  PARSE_RESUME,
  RECALIBRATE_MATCHING,
  SCHEDULES,
  SCHEDULE_TIME_ZONE,
  SCORE_MATCHES,
  SYNC_JOBS_QUEUES,
  WORKER_BOSS_OPTIONS,
  isLastAttempt,
  logFailure,
  queueEmbeddingIfSyncsDone,
  queueForUser,
  queueNext,
  runStep,
  startBoss,
  stopOnSignals,
} from "./queues.js";
import { settings } from "../env/settings.js";
import { closeDatabasePool } from "../../../database/client.js";

// A company whose fetch failed this many nights in a row is deleted with its jobs
const MAX_FETCH_FAILURES = 3;
// Feedback (job_matches) unchanged for this many days is deleted: retraining reads only the recent past.
const FEEDBACK_DAYS = 90;

const boss = await startBoss(WORKER_BOSS_OPTIONS);

for (const [queue, cron] of Object.entries(SCHEDULES))
  await boss.schedule(queue, cron, {}, { tz: SCHEDULE_TIME_ZONE, singletonKey: queue });

// Queues every company on its board's sync queue, one job per company.
await boss.work(DISPATCH_JOB_SYNCS, () =>
  logFailure(DISPATCH_JOB_SYNCS, async () => {
    const companies = await loadCompanies<Company>();
    let queued = 0;
    for (const [board, boardCompanies] of Map.groupBy(companies, (company) => company.job_board)) {
      for (let start = 0; start < boardCompanies.length; start += settings.syncInsertBatchSize) {
        const ids = await boss.insert(
          SYNC_JOBS_QUEUES[board],
          boardCompanies
            .slice(start, start + settings.syncInsertBatchSize)
            .map((company) => ({ data: company, singletonKey: `company:${company.id}` })),
          { returnId: true }, // without it insert resolves to null and queued stays 0.
        );
        queued += ids?.length ?? 0;
      }
    }
    console.log(`Queued ${queued}/${companies.length} companies to sync`);
    if (queued === 0) await queueNext(boss, EMBED_JOBS);
  }),
);

for (const [board, queue] of Object.entries(SYNC_JOBS_QUEUES) as [JobBoard, string][]) {
  const options = { includeMetadata: true, localConcurrency: syncConcurrency(board) } as const;
  await boss.work<Company, void, { includeMetadata: true }>(queue, options, ([job]) =>
    runStep(
      job!,
      async () => {
        const errors = await withBoardTurn(board, () => ingestCompany(job!.data, isLastAttempt(job!)));
        if (errors.length > 0) throw new Error(errors.join("\n"));
      },
      (error) => queueEmbeddingIfSyncsDone(boss, job!, error),
    ),
  );
}

// Cleansing follows even when some embeddings failed: they're tried again the next night.
await boss.work(EMBED_JOBS, { includeMetadata: true }, ([job]) =>
  runStep(
    job!,
    async () => {
      const contents = await embedJobContents(null, { page: 2000, batch: true });
      console.log(`Embedded ${contents.embedded}/${contents.missing} job contents, for ${contents.jobs} jobs`);
      const summaries = await embedJobSummaries(null, { page: 5000, batch: true });
      console.log(`Embedded ${summaries.embedded}/${summaries.missing} job summaries, for ${summaries.jobs} jobs`);
      const titles = await embedTitles(null, 5000);
      console.log(`Embedded ${titles.embedded} job titles`);
      const errors = [...contents.errors, ...summaries.errors, ...titles.errors];
      if (errors.length > 0) throw new Error(errors.join("\n"));
    },
    () => queueNext(boss, CLEANSE_DATA),
  ),
);

await boss.work(CLEANSE_DATA, () =>
  logFailure(CLEANSE_DATA, async () => {
    const [companies, feedback] = await Promise.all([
      deleteCompaniesWithFetchFailures(MAX_FETCH_FAILURES),
      deleteFeedbackBefore(new Date(Date.now() - FEEDBACK_DAYS * 24 * 60 * 60 * 1000).toISOString()),
    ]);
    const names = companies.map((c) => `${c.job_board}/${c.company_board_id}`).join(", ");
    console.log(`Deleted ${companies.length} companies whose fetch failed ${MAX_FETCH_FAILURES} nights in a row: ${names}`);
    console.log(`Deleted ${feedback} feedback rows not updated in ${FEEDBACK_DAYS} days`);
  }),
);

// Role summaries that failed to embed when their user confirmed are embedded before any scoring run starts.
try {
  const filled = await fillMissingSummaries();
  for (const error of filled.errors) console.error(`Working out role summaries: ${error}`);
} catch (err) {
  console.error("Working out role summaries failed:", err);
}

// At most four users scored at once, sharing DATABASE_CONNECTIONS.
const scoreOptions = { includeMetadata: true, localConcurrency: 4 } as const;
await boss.work<{ userId: string; incremental?: boolean }, void, { includeMetadata: true }>(SCORE_MATCHES, scoreOptions, ([job]) => {
  const { userId, incremental } = job!.data;
  return logFailure(job!.name, () => scoreAndTell({ userId, incremental, runId: job!.id, lastAttempt: isLastAttempt(job!) }));
});

readers.warm();
const parseOptions = {
  includeMetadata: true,
  localConcurrency: settings.resumeParseConcurrency,
  notifyPollingIntervalSeconds: NOTIFY_POLLING_SECONDS,
} as const;
await boss.work<ParseResumeData, void, { includeMetadata: true }>(PARSE_RESUME, parseOptions, ([job]) =>
  logFailure(job!.name, () => parseResume((data) => queueForUser(boss, PARSE_RESUME, data), job!.data, isLastAttempt(job!))),
);

await boss.work(DISCOVER_COMPANIES, () => logFailure(DISCOVER_COMPANIES, discoverCompanies));

await boss.work(RECALIBRATE_MATCHING, () =>
  logFailure(RECALIBRATE_MATCHING, async () => {
    const result = await retrainFromUsers();
    console.log(`Recalibration: ${result.outcome}`);
    for (const line of result.details) console.log(`  ${line}`);
  }),
);

console.log("Worker started");

stopOnSignals(boss, "pg-boss", {
  after: () => closeDatabasePool().catch((err) => console.error("The database pool did not close cleanly:", err)),
});
