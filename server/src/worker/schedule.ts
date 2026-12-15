import type { PgBoss } from "pg-boss";
import type { JobBoard } from "../jobBoards/clients/common/types.js";
import { syncConcurrency, withBoardTurn } from "../jobBoards/clients/common/concurrency.js";
import { ingestCompany, type Company } from "../jobBoards/ingest/ingestJobs.js";
import { deleteCompaniesWithFetchFailures, loadCompanies } from "../../../database/queries/companies.js";
import { embedJobContents } from "../matching/ai/embedding/jobs/jobContents.js";
import { embedJobSummaries } from "../matching/ai/embedding/jobs/jobSummaries.js";
import { embedJobTitles } from "../matching/ai/embedding/jobs/jobTitles.js";
import { deleteFeedbackBefore } from "../../../database/queries/feedback.js";
import { discoverCompanies } from "../jobBoards/discovery/discoverCompanies.js";
import { retrainFromUsers } from "../matching/training/retrainFromUsers.js";
import {
  CLEANSE_DATA,
  DISCOVER_COMPANIES,
  DISPATCH_JOB_SYNCS,
  EMBED_JOBS,
  RECALIBRATE_MATCHING,
  SCHEDULES,
  SCHEDULE_TIME_ZONE,
  SYNC_JOBS_QUEUES,
} from "./queues.js";
import { isLastAttempt, logFailure, queueEmbeddingIfSyncsDone, queueNext, runStep } from "./boss.js";
import { settings } from "../../../database/env.js";

// A company whose fetch failed this many nights in a row is deleted with its jobs
const MAX_FETCH_FAILURES = 3;
// Feedback (job_matches) unchanged for this many days is deleted: retraining reads only the recent past (whole row isn't deleted)
const FEEDBACK_DAYS = 90;

// The work that runs on a schedule: the nightly chain, recalibration and discovery.
export async function startScheduledWork(boss: PgBoss): Promise<void> {
  // this puts the initial message in each of the queues
  for (const [queue, cron] of Object.entries(SCHEDULES))
    await boss.schedule(queue, cron, {}, { tz: SCHEDULE_TIME_ZONE, singletonKey: queue });

  // Triggered by the message in this DISPATCH_JOBN_SYNCS queue for triggering the dispatching of each company in board-specific queue
  await boss.work(DISPATCH_JOB_SYNCS, () =>
    logFailure(DISPATCH_JOB_SYNCS, async () => {
      const companies = await loadCompanies<Company>();
      let queued = 0;
      for (const [board, boardCompanies] of Map.groupBy(companies, (company) => company.job_board)) {
        for (let start = 0; start < boardCompanies.length; start += settings.syncInsertBatchSize) {
          const ids = await boss.insert(
            // insert company specific messages in each job_board
            SYNC_JOBS_QUEUES[board],
            boardCompanies
              .slice(start, start + settings.syncInsertBatchSize)
              .map((company) => ({ data: company, singletonKey: `company:${company.id}` })),
            { returnId: true }, // without it insert resolves to null and queued stays 0.
          );
          queued += ids?.length ?? 0; // pg-bosses own id for a queue job, not stored in the core db
        }
      }
      console.log(`Queued ${queued}/${companies.length} companies to sync`);
      if (queued === 0) await queueNext(boss, EMBED_JOBS);
    }),
  );

  // Starts each of the board-specific queues to work (in the middle pipeline steps, we just put message into next qyeye after done)
  for (const [board, queue] of Object.entries(SYNC_JOBS_QUEUES) as [JobBoard, string][]) {
    const options = { includeMetadata: true, localConcurrency: syncConcurrency(board) } as const; // used to limit requests per board and take concurrent boards into account (synconcurrency
    await boss.work<Company, void, { includeMetadata: true }>(queue, options, ([job]) =>
      runStep(
        job!,
        async () => {
          const errors = await withBoardTurn(board, () => ingestCompany(job!.data, isLastAttempt(job!)));
          if (errors.length > 0) throw new Error(errors.join("\n"));
        },
        (error) => queueEmbeddingIfSyncsDone(boss, job!, error), // only publish embedding message when every single company is processed
      ),
    );
  }

  // Starts the embedding queue for embedding after one message is sent
  await boss.work(EMBED_JOBS, { includeMetadata: true }, ([job]) =>
    runStep(
      job!,
      async () => {
        const contents = await embedJobContents(null, { page: 2000, batch: true });
        console.log(`Embedded ${contents.embedded}/${contents.missing} job contents, for ${contents.jobs} jobs`);
        const summaries = await embedJobSummaries(null, { page: 5000, batch: true });
        console.log(`Embedded ${summaries.embedded}/${summaries.missing} job summaries, for ${summaries.jobs} jobs`);
        console.log(`Embedded ${await embedJobTitles(5000)} job titles`);
        const errors = [...contents.errors, ...summaries.errors];
        if (errors.length > 0) throw new Error(errors.join("\n"));
      },
      () => queueNext(boss, CLEANSE_DATA), // Put a message into CLEANSE_DATA queue
    ),
  );

  // Start processing once cleanse data message is gotten!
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

  // OUTSIDE OF THE PIPELINE

  // When scheduler puts in the weekly message to discover companies
  await boss.work(DISCOVER_COMPANIES, () => logFailure(DISCOVER_COMPANIES, discoverCompanies));

  // When scheduler puts in nightly message to retrain weights
  await boss.work(RECALIBRATE_MATCHING, () =>
    logFailure(RECALIBRATE_MATCHING, async () => {
      const result = await retrainFromUsers();
      console.log(`Recalibration: ${result.outcome}`);
      for (const line of result.details) console.log(`  ${line}`);
    }),
  );
}
