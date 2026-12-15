import { dailyQuotaUsedUp } from "../../setup/geminiClient.js";
import { embedByBatch, embedContent } from "./embedWithGemini.js";

const MAX_TEXTS_PER_REQUEST = 100; // the most texts one embedContent request takes

export interface EmbedResult {
  embedded: number;
  errors: string[];
  quotaReached: boolean; // Gemini's daily quota ran out and the rest will be embedded tmrw (429)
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

// converts number from embedding LLM to store in DB
export function toVector(values: number[]): string {
  return `[${values.join(",")}]`;
}

// What's kept of a summary's embedding (jobs.summary_embedding, role_summaries): its first dimensions, which rank jobs
// by summary as the whole embedding does (Gemini's embeddings put the most in the first), in a fraction of the space.
export const SUMMARY_DIMENSIONS = 128;
export const summaryVector = (embedding: number[]) => toVector(embedding.slice(0, SUMMARY_DIMENSIONS));
