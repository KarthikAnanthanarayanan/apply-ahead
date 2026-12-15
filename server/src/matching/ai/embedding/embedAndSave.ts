import { databasePool } from "../../../../../database/client.js";
import {
  loadUnembeddedJobContents,
  loadUnembeddedJobSummaries,
  saveJobContentEmbeddings,
  saveJobSummaryEmbeddings,
} from "../../../../../database/queries/jobs.js";
import { normaliseTitle } from "../../../../../database/queries/titles.js";
import { jobSummaryText } from "./summaryText.js";
import { embedByBatch, embedContent } from "./embedWithGemini.js";
import { dailyQuotaUsedUp } from "../setup/geminiClient.js";
import { embedIfNew } from "./embedIfNew.js";

const MAX_TEXTS_PER_REQUEST = 100; // the most texts one embedContent request takes

// gemini-embedding-2 takes no task type: the task is a prefix on the text instead (ai.google.dev/gemini-api/docs/embeddings,
// "Task types with Embeddings 2"). Each prefix below stands for the task type gemini-embedding-001 would be given.

// RETRIEVAL_QUERY: a profile (profiles.profile_embedding), the query that finds the ads of the jobs it suits.
//   "task: search result | query: Level: entry ..."
export function queryText(query: string): string {
  return `task: search result | query: ${query}`;
}

interface EmbedResult {
  embedded: number;
  errors: string[];
  quotaReached: boolean; // Gemini's daily quota ran out and the rest will be embedded tmrw (429)
}

// Embeds the content of jobs still without a content embedding (of these content keys, or every job's), once per key,
// and gives each key's embedding to all its jobs. batch: each page in one Batch API request (embedByBatch).
export async function embedJobContents(
  keys: string[] | null = null,
  { page = 200, batch = false } = {},
): Promise<EmbedResult & { missing: number; jobs: number }> {
  const result = { embedded: 0, errors: [] as string[], quotaReached: false, missing: 0, jobs: 0 };
  const wanted = keys === null ? null : [...new Set(keys)];
  for (let after: string | null = null; ;) {
    const rows = await loadUnembeddedJobContents(wanted, after, page);
    if (rows.length === 0) break;
    after = rows.at(-1)!.content_key;
    result.missing += rows.length;
    const contents = rows.flatMap((row) =>
      row.ad ? [{ key: row.content_key, text: embeddingText({ title: row.title, ad: row.ad }) }] : [],
    );
    const done = await embedInBatches(
      contents,
      (content) => content.text,
      async (batchContents, vectors) => {
        result.jobs += await saveJobContentEmbeddings(
          batchContents.map((content, i) => ({ key: content.key, embedding: toVector(vectors[i]!) })),
        );
      },
      "job contents",
      batch ? page : null,
    );
    result.embedded += done.embedded;
    result.errors.push(...done.errors);
    if (done.quotaReached) return { ...result, quotaReached: true };
    if (rows.length < page) break;
  }
  return result;
}

// RETRIEVAL_DOCUMENT: what a job's content embedding (jobs.content_embedding) is of, built from its row: its title with its
// ad (jobs.ad). Its hash is the job's content_key, so jobs alike in both share one embedding.
//   "title: Graduate Nurse | text: About the role ..."
export function embeddingText(job: { title: string; ad: string }): string {
  return `title: ${job.title} | text: ${job.ad}`;
}

// converts number from embedding LLM to store in DB
export function toVector(values: number[]): string {
  return `[${values.join(",")}]`;
}

// What's kept of a summary's embedding (jobs.summary_embedding, role_summaries): its first dimensions, which rank jobs
// by summary as the whole embedding does (Gemini's embeddings put the most in the first), in a fraction of the space.
export const SUMMARY_DIMENSIONS = 128;
export const summaryVector = (embedding: number[]) => toVector(embedding.slice(0, SUMMARY_DIMENSIONS));

// Embeds the titles titleMatch compares that title_embeddings doesn't have yet (null: every job title without one).
export async function embedTitles(titles: string[] | null, batchSize: number | null = null): Promise<number> {
  const titlesToEmbed =
    titles ??
    (
      await databasePool().query<{ title: string }>(
        `select distinct j.clean_title as title from jobs j
         where j.clean_title is not null and not exists (select 1 from title_embeddings t where t.title = j.clean_title)`,
        [],
      )
    ).rows.map((row) => row.title);
  return embedIfNew(titlesToEmbed, "title_embeddings", "title", "titles", batchSize);
}

// Embeds the summaries of jobs still without a summary embedding (of jobs with these clean titles, or every job), once
// each, and gives each summary's embedding to all its jobs. A summary is built from the job's row (jobSummaryText), and
// embedded as role summaries are (embedIfNew), so the two compare. page: clean titles a page.
export async function embedJobSummaries(
  cleanTitles: string[] | null = null,
  { page = 500, batch = false } = {},
): Promise<EmbedResult & { missing: number; jobs: number }> {
  const result = { embedded: 0, errors: [] as string[], quotaReached: false, missing: 0, jobs: 0 };
  const wanted = cleanTitles === null ? null : [...new Set(cleanTitles)];
  for (let after: string | null = null; ;) {
    const rows = await loadUnembeddedJobSummaries(wanted, after, page);
    if (rows.length === 0) break;
    after = rows.at(-1)!.clean_title;
    const summaries = Map.groupBy(rows, (row) => jobSummaryText(normaliseTitle(row.title), row.level ?? undefined));
    result.missing += summaries.size;
    const done = await embedInBatches(
      [...summaries.keys()],
      similarityText,
      async (batchSummaries, vectors) => {
        result.jobs += await saveJobSummaryEmbeddings(
          batchSummaries.flatMap((summary, i) =>
            summaries.get(summary)!.map(({ title: _, ...key }) => ({ ...key, embedding: summaryVector(vectors[i]!) })),
          ),
        );
      },
      "job summaries",
      batch ? page : null,
    );
    result.embedded += done.embedded;
    result.errors.push(...done.errors);
    if (done.quotaReached) return { ...result, quotaReached: true };
  }
  return result;
}

// batchSize: items embedded in one request through Gemini's Batch API (embedByBatch, nightly); null: MAX_TEXTS_PER_REQUEST
// a request through embedContent.
export async function embedInBatches<T>(
  items: T[],
  toText: (item: T) => string,
  save: (items: T[], vectors: number[][]) => Promise<void>,
  label: string,
  batchSize: number | null,
): Promise<EmbedResult> {
  const result: EmbedResult = { embedded: 0, errors: [], quotaReached: false };
  const size = batchSize ?? MAX_TEXTS_PER_REQUEST;
  for (let start = 0; start < items.length; start += size) {
    const batch = items.slice(start, start + size);
    try {
      const texts = batch.map(toText);
      await save(batch, await (batchSize === null ? embedContent(texts) : embedByBatch(texts)));
      result.embedded += batch.length;
    } catch (err) {
      // avoids error being saved over and over again to errors across batches
      if (err === dailyQuotaUsedUp) {
        result.quotaReached = true;
        break;
      }
      result.errors.push(`${label} ${start + 1}-${start + batch.length}: ${(err as Error).message}`);
    }
  }
  return result;
}

// SEMANTIC_SIMILARITY, the same on both sides: job summaries (jobs.summary_embedding) and the summaries of the roles
// users want (role_summaries), each a one-line summary (summaryText.ts).
//   "task: sentence similarity | query: Role: backend engineer. Level: senior."
export function similarityText(text: string): string {
  return `task: sentence similarity | query: ${text}`;
}
