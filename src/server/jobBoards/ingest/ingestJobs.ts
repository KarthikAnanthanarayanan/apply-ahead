import { createHash } from "node:crypto";
import { recordFetchFailure, resetFetchFailures, setEmptiedAt, setSyncedAt } from "../../../database/queries/jobBoards/companies.js";
import { deleteCompanyJobsById, loadStoredJobs, type StoredJobs, upsertJobRows } from "../../../database/queries/jobBoards/ingest/jobs.js";
import { DESCRIPTION_FETCHERS, type DescriptionBoard, fetchJobs, hasSeparateDescriptions } from "../clients/index.js";
import type { FetchedJob, JobBoard } from "../clients/common/types.js";
import { type EmploymentType, sydneyDay, type WorkMode } from "./parse/workModeJobTypeAndDate.js";
import type { Level } from "../../matching/profile/helpers/profileSchemas.js";
import { webUrlOrNull } from "../clients/common/http.js";
import { paceKey, waitForBoardSlot } from "../clients/common/concurrency.js";
import { jobDescription } from "./parse/descriptionText.js";
import { repeatedParagraphs } from "./parse/adWithoutBoilerplate.js";
import { jobDataToSave } from "./parse/savedJobData.js";
import { jobFacts, readPay } from "./parse/levelAndPay.js";
import { settings } from "../../../env/server.js";

export interface Company {
  id: string;
  name: string;
  job_board: JobBoard;
  company_board_id: string;
  emptied_at?: string | null; // the night its listing dropped (1 night grace before the missing jobs are deleted)
}

export interface JobRow {
  company_id: string;
  company_name?: string | null;
  board_job_id: string;
  title: string;
  city: string | null;
  state: string | null;
  apply_url: string | null;
  raw: Record<string, unknown>; // the board's data for the job (with its stored description on a board whose listing has none): not saved
  // Read from raw before saving (jobDataToSave)
  description?: string | null; // only for boards whose listing has none (Workday, BambooHR...): "<p>Build APIs...</p>"
  ad?: string | null; // "Build APIs in TypeScript..."
  level?: Level | null; // "entry"
  content_key?: string | null; // "a3f9..."
  clean_title?: string; // "software engineer"

  work_mode: WorkMode | null;
  employment_type: EmploymentType | null;
  posted_at: string;
  pay?: string | null; // "$90,000 - $110,000 + super", "$45/hr": as the board's API states it, else as the ad writes it
  content_hash?: string; // has this job's description changed since last time?
}

const MIN_JOBS_FOR_DROP_CHECK = 10;
const MIN_LISTED_SHARE = 0.5;

// worker function that runs for every board queue (the caller takes the board's turn, withBoardTurn)
export async function ingestCompany(company: Company, lastAttempt: boolean): Promise<string[]> {
  const label = `${company.job_board}/${company.company_board_id}`;

  // jobs already stored in the db, with their descriptions for boards whose listing has none
  let storedJobs: StoredJobs;
  try {
    storedJobs = await loadStoredJobs(company.id);
  } catch (err) {
    // a database failure says nothing about the board, so it doesn't count towards fetch_failures
    return [`${label}: ${(err as Error).message}`];
  }

  const errors: string[] = [];
  const ingestedAt = new Date().toISOString();
  // the stored ids let a fetcher skip detail requests for jobs it already has and read the whole board, not just enough for discovery
  const fetched = await fetchJobs(company.job_board, company.company_board_id, new Set(storedJobs.keys()));
  if (!fetched.ok) {
    const fetchError = `${label}: fetch failed: ${fetched.reason}`;
    if (!lastAttempt || fetched.status === 429) return [fetchError]; // don't add strike in db if server is too busy
    // fetch_failures counts nights, not attempts: only a night's last attempt adds one (none when the company is gone since)
    const countError = await recordFetchFailure(company.id).then(
      () => null,
      (err: Error) => err.message,
    );
    return countError ? [fetchError, `${label}: counting the failure failed: ${countError}`] : [fetchError];
  }
  if (hasSeparateDescriptions(company.job_board)) storedJobs = await loadStoredJobs(company.id, true);

  const rows = australianJobRows(company.id, fetched.jobs, Date.parse(ingestedAt), storedJobs); // Australia/null filter, no valid apply link and dups
  // A Prosple role keeps the employer it names, else Prosple as backup and every other job is company's own
  for (const row of rows) row.company_name ||= company.name; // company.name IS WHERE PROSPLE comes from as backup

  const statusError = await resetFetchFailures(company.id).catch((err: Error) => err.message);
  if (statusError) errors.push(`${label}: recording the fetch failed: ${statusError}`);

  // Fetch nested descriptions for any that don't have one yet
  if (hasSeparateDescriptions(company.job_board)) await fillDescriptions(company, company.job_board, rows);

  const changedRows = rowsToSave(rows, storedJobs);

  // job: its employer's boilerplate (paragraphs repeated across that employer's ads; several employers only on Prosple)
  const boilerplate = new Map<JobRow, Set<string>>();
  for (const employerRows of Map.groupBy(rows, (row) => row.company_name!.trim().toLowerCase()).values()) {
    const employerBoilerplate = repeatedParagraphs(employerRows.map((job) => jobDescription(company.job_board, job.raw)));
    for (const job of employerRows) boilerplate.set(job, employerBoilerplate);
  }
  // read each changed job's columns from its board data, without its employer's boilerplate
  for (const row of changedRows) {
    const description = jobDescription(company.job_board, row.raw);
    const { level, employmentType } = jobFacts(row.title, description, row.employment_type);
    row.employment_type = employmentType ?? row.employment_type;
    row.pay ??= readPay(description);
    Object.assign(row, jobDataToSave(company.job_board, row.title, row.raw, level, boilerplate.get(row)!));
  }

  // Save in batches
  for (let start = 0; start < changedRows.length; start += settings.ingestSaveBatchSize) {
    const batch = changedRows.slice(start, start + settings.ingestSaveBatchSize).map(({ raw: _, ...columns }) => columns); // raw isn't saved
    if (!(await upsertJobRows(batch).catch((err: Error) => err.message))) continue; // don't avoid all batches failing if one messed up
    for (const row of batch) {
      const rowError = await upsertJobRows([row]).catch((err: Error) => err.message); // fallback is to save one job at a time
      if (rowError) errors.push(`${label}: saving job ${row.board_job_id} ("${row.title}") failed: ${rowError}`);
    }
  }

  // Cleanup jobs that have closed using tonight as the source of truth (liveIds is an allowlist for deleting, NOT saving)
  const liveIds = new Set([...rows.map((row) => row.board_job_id), ...(fetched.unplacedIds ?? [])]);
  let deleteError: string | null = null;
  try {
    // A listing of nothing, or under half of 10+ stored jobs, is probably the board glitching: keep its jobs a night (emptied_at)
    const listed = new Set([...liveIds, ...fetched.jobs.map((job) => job.boardJobId).filter((id) => storedJobs.has(id))]).size;
    const listingShrank =
      (listed === 0 && storedJobs.size > 0) || (storedJobs.size >= MIN_JOBS_FOR_DROP_CHECK && listed < storedJobs.size * MIN_LISTED_SHARE);
    if (listingShrank && !fetched.partial && !company.emptied_at) {
      await setEmptiedAt(company.id, ingestedAt);
    } else if (!fetched.partial) {
      if (company.emptied_at) await setEmptiedAt(company.id, null); // reset emptied_at
      await deleteCompanyJobsById(
        company.id,
        [...storedJobs.keys()].filter((id) => !liveIds.has(id)),
      );
      await setSyncedAt(company.id, ingestedAt);
    }
  } catch (err) {
    deleteError = (err as Error).message;
  }
  if (deleteError) errors.push(`${label}: deleting closed jobs failed: ${deleteError}`);

  return errors;
}

const MAX_LIMITED_IN_A_ROW = 5;

// Nested fetch for descrption
export async function fillDescriptions(company: Company, jobBoard: DescriptionBoard, rows: JobRow[]): Promise<void> {
  const rowsWithoutDescription = rows.filter((row) => typeof row.raw.description !== "string"); // see if the description is missing
  if (rowsWithoutDescription.length === 0) return;

  let limitedInARow = 0;
  for (const row of rowsWithoutDescription) {
    await waitForBoardSlot(paceKey(jobBoard, company.company_board_id));
    const fetchedDescription = await DESCRIPTION_FETCHERS[jobBoard](company.company_board_id, row.board_job_id);
    if (fetchedDescription.ok && fetchedDescription.overseas) rows.splice(rows.indexOf(row), 1);
    if (fetchedDescription.ok && fetchedDescription.description) row.raw = { ...row.raw, description: fetchedDescription.description };
    limitedInARow = !fetchedDescription.ok && [undefined, 429, 503].includes(fetchedDescription.status) ? limitedInARow + 1 : 0;
    if (limitedInARow >= MAX_LIMITED_IN_A_ROW) break;
  }
}

export function australianJobRows(companyId: string, jobs: FetchedJob[], now: number, storedJobs: StoredJobs = new Map()): JobRow[] {
  const rows: JobRow[] = [];
  for (const job of jobs) {
    // A job outside Australia, or with no link to apply through, isn't listed.
    const applyUrl = webUrlOrNull(job.applyUrl);
    if (job.country === null || applyUrl === null) continue;
    const storedJob = storedJobs.get(job.boardJobId);
    rows.push({
      company_id: companyId,
      ...(job.companyName !== undefined ? { company_name: job.companyName } : {}),
      board_job_id: job.boardJobId,
      title: job.title,
      city: job.city,
      state: job.state,
      apply_url: applyUrl,
      raw: storedJob?.description && job.raw.description === undefined ? { ...job.raw, description: storedJob.description } : job.raw,
      work_mode: job.metadata.workMode,
      employment_type: job.metadata.employmentType,
      // The board's posting date, else the one stored on an earlier night (Workday's "30+ Days Ago" is no longer exact),
      posted_at: new Date(sydneyDay(job.metadata.postedAt ?? storedJob?.postedAt ?? job.updatedAt ?? now)).toISOString(),
      pay: job.pay,
    });
  }
  return rows;
}

// The rows whose content changed since they were saved, each given its content_hash
export function rowsToSave(rows: JobRow[], storedJobs: StoredJobs): JobRow[] {
  return rows.filter((row) => {
    const { content_hash: _, ...content } = row;
    row.content_hash = createHash("sha256").update(JSON.stringify(content)).digest("hex");
    return storedJobs.get(row.board_job_id)?.contentHash !== row.content_hash;
  });
}
