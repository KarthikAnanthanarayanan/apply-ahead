import { deleteCompaniesWithFetchFailures } from "../../../database/queries/companies.js";
import { deleteFeedbackBefore } from "../../../database/queries/feedback.js";

// A company whose fetch failed this many nights in a row is deleted with its jobs
const MAX_FETCH_FAILURES = 3;
// Feedback (job_matches) unchanged for this many days is deleted: retraining reads only the recent past (whole row isn't deleted)
const FEEDBACK_DAYS = 90;

// The nightly chain's last step: deletes stale and bad data.
export async function cleanseData(): Promise<void> {
  const [companies, feedback] = await Promise.all([
    deleteCompaniesWithFetchFailures(MAX_FETCH_FAILURES),
    deleteFeedbackBefore(new Date(Date.now() - FEEDBACK_DAYS * 24 * 60 * 60 * 1000).toISOString()),
  ]);
  const names = companies.map((c) => `${c.job_board}/${c.company_board_id}`).join(", ");
  console.log(`Deleted ${companies.length} companies whose fetch failed ${MAX_FETCH_FAILURES} nights in a row: ${names}`);
  console.log(`Deleted ${feedback} feedback rows not updated in ${FEEDBACK_DAYS} days`);
}
