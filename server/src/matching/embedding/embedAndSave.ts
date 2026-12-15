import { supabase } from "../../../../database/client.js";
import { quotedList, requestSizedBatches } from "../../../../database/queries/quotedList.js";
import {
  loadUnembeddedJobContents,
  loadUnembeddedJobSummaries,
  saveJobContentEmbeddings,
  saveJobSummaryEmbeddings,
} from "../../../../database/queries/jobs.js";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import { jobSummaryText } from "./summaryText.js";
import { embedBatchSize, embedByBatch, embedContent } from "./embedWithGemini.js";
import { GeminiDailyQuotaError } from "../gemini/geminiClient.js";
import { errorMessage } from "../../env/errorMessage.js";
import { runQuery } from "../../env/database.js";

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
  for (let after: string | null = null; ; ) {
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
      false,
    );
    result.embedded += done.embedded;
    result.errors.push(...done.errors);
    if (done.quotaReached) return { ...result, quotaReached: true };
    if (rows.length < page) break;
  }
  return result;
}

// RETRIEVAL_DOCUMENT: what a job's content embedding (jobs.content_embedding) is of, built from its row: its title with its
// ad (raw_data.ad). Its hash is the job's content_key, so jobs alike in both share one embedding.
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
const summaryVector = (embedding: number[]) => toVector(embedding.slice(0, SUMMARY_DIMENSIONS));

// Embeds the titles titleMatch compares that title_embeddings doesn't have yet (null: every job title without one).
export async function embedTitles(
  titles: string[] | null,
  batchSize: number | null = null,
  onDemand = false,
): Promise<EmbedResult & { stored: Set<string> }> {
  const titlesToEmbed =
    titles ??
    (
      await runQuery<{ title: string }>(
        `select distinct j.raw_data->>'clean_title' as title from jobs j
         where j.raw_data ? 'clean_title' and not exists (select 1 from title_embeddings t where t.title = j.raw_data->>'clean_title')`,
        [],
      )
    ).rows.map((row) => row.title);
  return embedNew(titlesToEmbed, "title_embeddings", "title", "titles", batchSize, onDemand);
}

// Embeds the texts a table keyed by text (role_summaries, title_embeddings) doesn't have yet, and says which of them it
// has now (stored). A text another save added first keeps its own embedding.
export async function embedNew(
  texts: string[],
  table: string,
  key: string,
  label: string,
  batchSize: number | null,
  onDemand: boolean,
): Promise<EmbedResult & { stored: Set<string> }> {
  const distinct = [...new Set(texts)];
  const stored = new Set<string>();
  for (const batch of requestSizedBatches(distinct)) {
    const { data, error } = await supabase.from(table).select(key).filter(key, "in", quotedList(batch));
    if (error) throw new Error(`Could not load ${table}: ${error.message}`);
    for (const row of data as unknown as Record<string, string>[]) stored.add(row[key]!);
  }
  const result = await embedInBatches(
    distinct.filter((text) => !stored.has(text)),
    similarityText,
    async (batch, vectors) => {
      const rows = batch.map((text, i) => ({ [key]: text, embedding: summaryVector(vectors[i]!) }));
      const { error } = await supabase.from(table).upsert(rows, { onConflict: key, ignoreDuplicates: true });
      if (error) throw new Error(`Could not save ${table}: ${error.message}`);
      for (const text of batch) stored.add(text);
    },
    label,
    batchSize,
    onDemand,
  );
  return { ...result, stored };
}

// Embeds the summaries of jobs still without a summary embedding (of jobs with these clean titles, or every job), once
// each, and gives each summary's embedding to all its jobs. A summary is built from the job's row (jobSummaryText), and
// embedded as role summaries are (embedNew), so the two compare. page: clean titles a page.
export async function embedJobSummaries(
  cleanTitles: string[] | null = null,
  { page = 500, batch = false } = {},
): Promise<EmbedResult & { missing: number; jobs: number }> {
  const result = { embedded: 0, errors: [] as string[], quotaReached: false, missing: 0, jobs: 0 };
  const wanted = cleanTitles === null ? null : [...new Set(cleanTitles)];
  for (let after: string | null = null; ; ) {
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
      false,
    );
    result.embedded += done.embedded;
    result.errors.push(...done.errors);
    if (done.quotaReached) return { ...result, quotaReached: true };
  }
  return result;
}

// batchSize: items embedded in one request through Gemini's Batch API (embedByBatch, nightly); null: as many as one
// embedContent request takes.
async function embedInBatches<T>(
  items: T[],
  toText: (item: T) => string,
  save: (items: T[], vectors: number[][]) => Promise<void>,
  label: string,
  batchSize: number | null,
  onDemand: boolean,
): Promise<EmbedResult> {
  const result: EmbedResult = { embedded: 0, errors: [], quotaReached: false };
  const size = batchSize ?? embedBatchSize(onDemand);
  for (let start = 0; start < items.length; start += size) {
    const batch = items.slice(start, start + size);
    try {
      const texts = batch.map(toText);
      await save(batch, await (batchSize === null ? embedContent(texts, onDemand) : embedByBatch(texts)));
      result.embedded += batch.length;
    } catch (err) {
      // avoids error being saved over and over again to errors across batches
      if (err instanceof GeminiDailyQuotaError) {
        result.quotaReached = true;
        break;
      }
      result.errors.push(`${label} ${start + 1}-${start + batch.length}: ${errorMessage(err)}`);
    }
  }
  return result;
}

// SEMANTIC_SIMILARITY, the same on both sides: job summaries (jobs.summary_embedding) and the summaries of the roles
// users want (role_summaries), each a one-line summary (summaryText.ts).
//   "task: sentence similarity | query: Role: backend engineer. Level: senior."
function similarityText(text: string): string {
  return `task: sentence similarity | query: ${text}`;
}
