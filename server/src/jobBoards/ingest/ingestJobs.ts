import { createHash } from "node:crypto";
import { loadFetchFailures, updateCompany } from "../../../../database/queries/companies.js";
import { deleteCompanyJobsById, loadStoredJobs, type StoredJobs, upsertJobRows } from "../../../../database/queries/jobs.js";
import { load } from "cheerio/slim";
import { decodeHTMLStrict } from "entities/decode";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import { fetchJobs } from "../clients/index.js";
import * as bamboohr from "../clients/boards/bamboohr.js";
import * as jobadder from "../clients/boards/jobadder.js";
import * as oracle from "../clients/boards/oracle.js";
import * as rippling from "../clients/boards/rippling.js";
import * as smartrecruiters from "../clients/boards/smartrecruiters.js";
import * as workday from "../clients/boards/workday.js";
import type { AtsJob, JobBoard } from "../clients/common/types.js";
import { records, stringOrNull } from "../clients/common/http.js";
import { paceKey, waitForBoardSlot } from "../clients/common/concurrency.js";
import { errorMessage } from "../../shared/utils.js";
import { documentText } from "../../ai/embeddings.js";
import { jobSummaryText } from "../../matching/signals.js";
import { jobFacts } from "./parse/facts.js";
import { baseTitle } from "./parse/titles.js";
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

// Nested description fetchers
export const DESCRIPTION_FETCHERS = {
  workday: workday.fetchDescription,
  bamboohr: bamboohr.fetchDescription,
  jobadder: jobadder.fetchDescription,
  rippling: rippling.fetchDescription,
  smartrecruiters: smartrecruiters.fetchDescription,
  oracle: oracle.fetchDescription,
};
export type DescriptionBoard = keyof typeof DESCRIPTION_FETCHERS;

export function hasSeparateDescriptions(jobBoard: JobBoard): jobBoard is DescriptionBoard {
  return Object.hasOwn(DESCRIPTION_FETCHERS, jobBoard);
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

// Check if apply URL is valid
export function webUrlOrNull(value: unknown): string | null {
  const text = stringOrNull(value)?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? text : null;
  } catch {
    return null;
  }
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

// description: read back for boards whose listing has none (DESCRIPTION_FETCHERS); every other board key is read fresh.
const STORED_KEYS = new Set<string>(["description", "facts", "ad", "content_key", "summary", "clean_title"]);

// Basically rewrites the whole raw_data JSON blob for new and changed jobs
export function storedRaw(
  jobBoard: JobBoard,
  title: string,
  raw: Record<string, unknown>,
  { employmentType = null, repeated }: { employmentType?: string | null; repeated?: ReadonlySet<string> } = {},
): Record<string, unknown> {
  const { facts: _facts, content_key: _key, ad: _ad, summary: _summary, clean_title: _title, ...board } = raw;
  const description = jobDescription(jobBoard, board);
  const ad = cleanAd(description, repeated); // takes away boilerplate info
  const facts = jobFacts(title, description, employmentType);
  const normalised = normaliseTitle(title);
  const read = {
    ...board,
    facts,
    summary: jobSummaryText(normalised, facts),
    clean_title: baseTitle(normalised),
    ad,
    ...(ad ? { content_key: createHash("sha256").update(documentText(title, ad)).digest("hex") } : {}),
  };
  return Object.fromEntries(Object.entries(read).filter(([key]) => STORED_KEYS.has(key)));
}

// Parses job's description from raw description string (could contain html chars etc.) -> string
export function jobDescription(jobBoard: JobBoard, raw: Record<string, unknown>): string {
  let html: unknown;
  switch (jobBoard) {
    case "ashby":
      return stringOrNull(raw.descriptionPlain) ?? "";
    case "lever": {
      // Lever keeps requirements and responsibilities in lists: [{ text: "Requirements", content: "<li>…</li>" }]
      const lists = records(raw.lists).map((list) => {
        const content = stringOrNull(list.content);
        return [stringOrNull(list.text), content && htmlToText(content)].filter(Boolean).join("\n");
      });
      return [stringOrNull(raw.descriptionPlain), ...lists, stringOrNull(raw.additionalPlain)].filter(Boolean).join("\n");
    }
    case "greenhouse":
      html = raw.content;
      break;
    case "teamtailor":
      html = raw.content_html;
      break;
    case "workable":
    case "prosple":
    case "workday":
    case "bamboohr":
    case "jobadder":
    case "rippling":
    case "smartrecruiters":
    case "oracle":
      html = raw.description;
  }
  const text = stringOrNull(html);
  // Greenhouse and some Workday sites escape their HTML once more ("&lt;p&gt;", "&amp;#xa;"), so entities are decoded
  // before tags are removed.
  return text ? htmlToText(decodeHTMLStrict(text)) : "";
}

// Read up to 200 KB of a description: htmlparser2 slows quadratically on deeply nested unclosed tags, so a huge one would
// stall ingest.
const MAX_HTML_CHARS = 200_000;
const LINE_ENDS = new Set(["br", "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ul", "ol"]);

// The text, read in one walk over the parsed page: cheerio's text() recurses once per level (a few thousand nested tags
// overflow the stack), and editing the tree first (.after on every <p>) takes time quadratic in the number of tags.
export function htmlToText(html: string): string {
  let text = "";
  let node = load(html.slice(0, MAX_HTML_CHARS)).root()[0]!.firstChild;
  while (node) {
    if (node.type === "text") text += node.data;
    if (node.type === "script" || node.type === "style") text += " ";
    else if ("name" in node && node.name === "li") text += "\n- ";
    if (node.type === "tag" && node.firstChild) {
      node = node.firstChild;
      continue;
    }
    // Leave this node, and every parent it's the last child of.
    for (;;) {
      if ("name" in node && LINE_ENDS.has(node.name)) text += "\n";
      if (node.next) {
        node = node.next;
        break;
      }
      node = node.parent as typeof node;
      if (!node) break;
    }
  }
  return text
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();
}

// A job's ad as matching reads it: its lines without the paragraphs its company repeats in other ads (who the company is,
// benefits, how to apply). Built at ingest.
export const MIN_AD_CHARS = 300; // fewer left than this and the job counts as having no ad
export const MAX_AD_CHARS = 6_000;
// A paragraph in this many of a company's ads is the company's, not the job's.
const REPEATED_IN_ADS = 3;

function adLines(description: string): string[] {
  return description
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

// A paragraph as it's compared across a company's ads: its words, in lower case.
export function paragraphKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// The paragraphs found in at least REPEATED_IN_ADS of these ads (jobDescription), one company's, by paragraphKey. An ad
// listed more than once (the same text for several places) counts once.
export function repeatedParagraphs(descriptions: string[]): Set<string> {
  const counts = new Map<string, number>();
  const seenAds = new Set<string>();
  for (const description of descriptions) {
    const lines = adLines(description);
    const ad = lines.join("\n");
    if (seenAds.has(ad)) continue;
    seenAds.add(ad);
    for (const key of new Set(lines.map(paragraphKey).filter(Boolean))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set([...counts].flatMap(([key, count]) => (count >= REPEATED_IN_ADS ? [key] : [])));
}

// The ad, from its description (jobDescription), without the paragraphs its company repeats in other ads (repeated, from
// repeatedParagraphs), at most MAX_AD_CHARS. When that leaves under MIN_AD_CHARS (a company's templated ads, where
// they're the job's own duties and requirements), it's the whole ad. Null when even the whole ad is under MIN_AD_CHARS: the job has no ad to match on.
export function cleanAd(description: string, repeated: ReadonlySet<string> = new Set()): string | null {
  const lines = adLines(description);
  const unrepeated = lines.filter((line) => !repeated.has(paragraphKey(line)));
  const kept = length(unrepeated) >= MIN_AD_CHARS ? unrepeated : lines;
  return length(kept) >= MIN_AD_CHARS ? capped(kept) : null;
}

function length(lines: string[]): number {
  return lines.reduce((sum, line) => sum + line.length + 1, 0) - (lines.length > 0 ? 1 : 0);
}

// The lines joined, cut at the last whole line within MAX_AD_CHARS (or at a word, when the first line is longer).
function capped(lines: string[]): string {
  const text = lines.join("\n");
  if (text.length <= MAX_AD_CHARS) return text;
  const part = text.slice(0, MAX_AD_CHARS - 1);
  const cut = part.lastIndexOf("\n");
  if (cut > MAX_AD_CHARS / 2) return `${part.slice(0, cut)}\n…`;
  const space = part.lastIndexOf(" ");
  return `${space > MAX_AD_CHARS / 2 ? part.slice(0, space) : part}…`;
}
