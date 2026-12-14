import { createHash } from "node:crypto";
import { loadFetchFailures, updateCompany } from "../../../../database/queries/companies.js";
import { deleteCompanyJobsById, loadStoredJobs, type StoredJobs, upsertJobRows } from "../../../../database/queries/jobs.js";
import { DESCRIPTION_FETCHERS, type DescriptionBoard, fetchJobs, hasSeparateDescriptions } from "../clients/index.js";
import type { AtsJob, JobBoard } from "../clients/common/types.js";
import { webUrlOrNull } from "../clients/common/http.js";
import { paceKey, waitForBoardSlot } from "../clients/common/concurrency.js";
import { errorMessage } from "../../shared/utils.js";
import { jobDescription } from "./parse/descriptionText.js";
import { repeatedParagraphs } from "./parse/adWithoutBoilerplate.js";
import { storedRaw } from "./parse/savedJobData.js";
import { settings } from "../../shared/env.js";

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
  raw_data: Record<string, unknown>;
  work_mode: string | null;
  employment_type: string | null;
  posted_at: string;
  content_hash?: string; // has this job's description changed since last time?
}

const MIN_JOBS_FOR_DROP_CHECK = 10;
const MAX_DROP_SHARE = 0.5;

// worker function that runs for every board queue (the caller takes the board's turn, withBoardTurn)
export async function ingestCompany(company: Company, lastAttempt: boolean): Promise<string[]> {
  const label = `${company.job_board}/${company.company_board_id}`;

  // jobs already stored in the db, with their descriptions for boards whose listing has none
  let stored: StoredJobs;
  try {
    stored = await loadStoredJobs(company.id, hasSeparateDescriptions(company.job_board));
  } catch (err) {
    // a database failure says nothing about the board, so it doesn't count towards fetch_failures
    return [`${label}: ${errorMessage(err)}`];
  }

  const errors: string[] = [];
  const ingestedAt = new Date().toISOString();
  // the stored ids let a fetcher skip detail requests for jobs it already has and read the whole board, not just enough for discovery
  const fetched = await fetchJobs(company.job_board, company.company_board_id, new Set(stored.keys()));
  if (!fetched.ok) {
    const fetchError = `${label}: fetch failed: ${fetched.reason}`;
    if (!lastAttempt) return [fetchError];
    const countError = await addFetchFailure(company.id); // again if it fails on last attempt, we count as a fetchError
    return countError ? [fetchError, `${label}: counting the failure failed: ${countError}`] : [fetchError];
  }

  const rows = filterJobs(company.id, fetched.jobs, Date.parse(ingestedAt), stored); // Australia/null filter, no valid apply link and dups
  // A Prosple role keeps the employer it names, else Prosple as backup and every other job is company's own
  for (const row of rows) row.company_name ||= company.name; // company.name IS WHERE PROSPLE comes from as backup

  const statusError = await updateCompany(company.id, { fetch_failures: 0 }).catch(errorMessage);
  if (statusError) errors.push(`${label}: recording the fetch failed: ${statusError}`);

  // Fetch nested descriptions for any that don't have one yet
  if (hasSeparateDescriptions(company.job_board)) await fillDescriptions(company, company.job_board, rows);

  const changed = rowsToSave(rows, stored);

  // job: its employer's boilerplate (paragraphs repeated across that employer's ads; several employers only on Prosple)
  const boilerplate = new Map<JobRow, Set<string>>();
  for (const jobs of Map.groupBy(rows, (row) => row.company_name!.trim().toLowerCase()).values()) {
    const paragraphs = repeatedParagraphs(jobs.map((job) => jobDescription(company.job_board, job.raw_data)));
    for (const job of jobs) boilerplate.set(job, paragraphs);
  }
  // clean all raw_jobs using that boilerplate (jobs have raw_data rewritten)
  for (const row of changed)
    row.raw_data = storedRaw(company.job_board, row.title, row.raw_data, {
      employmentType: row.employment_type,
      repeated: boilerplate.get(row),
    });

  // Save in batches
  for (let start = 0; start < changed.length; start += settings.ingestSaveBatchSize) {
    const batch = changed.slice(start, start + settings.ingestSaveBatchSize);
    if (!(await upsertJobRows(batch).catch(errorMessage))) continue; // don't avoid all batches failing if one messed up
    for (const row of batch) {
      const rowError = await upsertJobRows([row]).catch(errorMessage); // fallback is to save one job at a time
      if (rowError) errors.push(`${label}: saving job ${row.board_job_id} ("${row.title}") failed: ${rowError}`);
    }
  }

  // Cleanup jobs that have closed using tonight as the source of truth
  const liveIds = new Set(rows.map((row) => row.board_job_id));
  let deleteError: string | null = null;
  try {
    // A listing of nothing, or under half of 10+ stored jobs, is probably the board glitching: keep its jobs a night (emptied_at)
    const dropped =
      (liveIds.size === 0 && stored.size > 0) || (stored.size >= MIN_JOBS_FOR_DROP_CHECK && liveIds.size < stored.size * MAX_DROP_SHARE);
    if (dropped && !company.emptied_at) {
      console.warn(`${label}: listed ${liveIds.size} of its ${stored.size} stored jobs, keeping them until the next night`);
      deleteError = await updateCompany(company.id, { emptied_at: ingestedAt });
    } else {
      if (company.emptied_at) deleteError = await updateCompany(company.id, { emptied_at: null }); // reset emptied_at
      if (!deleteError)
        await deleteCompanyJobsById(
          company.id,
          [...stored.keys()].filter((id) => !liveIds.has(id)),
        );
    }
  } catch (err) {
    deleteError = errorMessage(err);
  }
  if (deleteError) errors.push(`${label}: deleting closed jobs failed: ${deleteError}`);

  return errors;
}

// fetch_failures counts nights, not attempts: only a night's last attempt adds one.
async function addFetchFailure(companyId: string): Promise<string | null> {
  try {
    const { failures, error } = await loadFetchFailures(companyId);
    if (error) return error;
    if (failures === null) return null; // deleted since it was queued
    return await updateCompany(companyId, { fetch_failures: failures + 1 });
  } catch (err) {
    return errorMessage(err);
  }
}

const MAX_LIMITED_IN_A_ROW = 5;

// Nested fetch for descrption
export async function fillDescriptions(company: Company, board: DescriptionBoard, rows: JobRow[]): Promise<void> {
  const label = `${company.job_board}/${company.company_board_id}`;
  const missing = rows.filter((row) => typeof row.raw_data.description !== "string"); // see if raw_description is missing
  if (missing.length === 0) return;

  let fetched = 0;
  let limitedInARow = 0;
  const failures: string[] = [];
  for (const [i, row] of missing.entries()) {
    await waitForBoardSlot(paceKey(board, company.company_board_id));
    const res = await DESCRIPTION_FETCHERS[board](company.company_board_id, row.board_job_id);
    if (!res.ok) failures.push(`${row.board_job_id}: ${res.reason}`);
    else if (!res.description) failures.push(`${row.board_job_id}: detail has no description`);
    else {
      row.raw_data = { ...row.raw_data, description: res.description };
      fetched++;
    }
    limitedInARow = !res.ok && (res.status === 429 || res.status === 503) ? limitedInARow + 1 : 0;
    if (limitedInARow >= MAX_LIMITED_IN_A_ROW) {
      failures.push(`stopped after ${MAX_LIMITED_IN_A_ROW} refused in a row, ${missing.length - i - 1} left`);
      break;
    }
  }
  console.log(`${label}: fetched ${fetched}/${missing.length} missing descriptions`);
  if (failures.length > 0)
    console.warn(
      `${label}: descriptions not fetched, tried again next night: ${failures.slice(0, 5).join("; ")}${failures.length > 5 ? ` and ${failures.length - 5} more` : ""}`,
    );
}

export function filterJobs(companyId: string, jobs: AtsJob[], now: number, stored: StoredJobs = new Map()): JobRow[] {
  const rows: JobRow[] = [];
  for (const job of jobs) {
    // A job outside Australia, or with no link to apply through, isn't listed.
    const applyUrl = webUrlOrNull(job.applyUrl);
    if (job.country === null || applyUrl === null) continue;
    const storedJob = stored.get(job.boardJobId);
    rows.push({
      company_id: companyId,
      ...(job.companyName !== undefined ? { company_name: job.companyName } : {}),
      board_job_id: job.boardJobId,
      title: job.title,
      city: job.city,
      state: job.state,
      apply_url: applyUrl,
      raw_data: storedJob?.description && job.raw.description === undefined ? { ...job.raw, description: storedJob.description } : job.raw,
      work_mode: job.metadata.workMode,
      employment_type: job.metadata.employmentType,
      // The board's posting date, else the one stored on an earlier night (Workday's "30+ Days Ago" is no longer exact),
      posted_at: job.metadata.postedAt ?? storedJob?.postedAt ?? job.updatedAt ?? new Date(now).toISOString(),
    });
  }
  return rows;
}

// The rows whose content changed since they were saved, each given its content_hash
export function rowsToSave(rows: JobRow[], stored: StoredJobs): JobRow[] {
  return rows.filter((row) => {
    const { content_hash: _, ...content } = row;
    row.content_hash = createHash("sha256").update(JSON.stringify(content)).digest("hex");
    return stored.get(row.board_job_id)?.contentHash !== row.content_hash;
  });
}
