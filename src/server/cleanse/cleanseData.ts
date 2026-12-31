import { deleteCompaniesWithFetchFailures } from "../../database/queries/jobBoards/companies.js";
import { deleteDuplicateOracleJobs, deleteUnsyncedJobs } from "../../database/queries/jobBoards/ingest/jobs.js";
import { deleteFeedbackBefore } from "../../database/queries/matching/training/feedback.js";

// A company whose fetch failed this many nights in a row is deleted with its jobs
const MAX_FETCH_FAILURES = 3;
// Feedback (job_matches) unchanged for this many days is deleted: retraining reads only the recent past (whole row isn't deleted)
const FEEDBACK_DAYS = 90;
const UNSYNCED_DAYS = 7;
const WORKDAY_UNSYNCED_DAYS = 21;

// The nightly chain's last step: deletes stale and bad data.
export async function cleanseData(): Promise<void> {
  await Promise.all([
    deleteCompaniesWithFetchFailures(MAX_FETCH_FAILURES),
    deleteFeedbackBefore(new Date(Date.now() - FEEDBACK_DAYS * 24 * 60 * 60 * 1000).toISOString()),
  ]);
  await deleteUnsyncedJobs(UNSYNCED_DAYS, WORKDAY_UNSYNCED_DAYS);
  await deleteDuplicateOracleJobs();
}
