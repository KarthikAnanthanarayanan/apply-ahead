import { setTimeout as sleep } from "node:timers/promises";
import { JobState } from "@google/genai";
import { gemini, withRetries } from "../../setup/geminiClient.js";
import { withBatchEmbedLimit } from "../jobs/batchEmbedLimiter.js";
import { withEmbedContentLimit } from "../profiles/embedContentLimiter.js";
import { settings } from "../../../../../../database/env.js";

const EMBEDDING_DIMENSIONS = 768; // the vector(768) columns; gemini-embedding-2 returns these unit length

const BATCH_POLL_MS = 30_000;
const BATCH_DONE = new Set<string>([
  JobState.JOB_STATE_SUCCEEDED,
  JobState.JOB_STATE_FAILED,
  JobState.JOB_STATE_CANCELLED,
  JobState.JOB_STATE_EXPIRED,
]);

// Gemini's Batch API: half the price of embedContent, answered within minutes to hours, so only nightly work waits on it.
// One batch of at most MAX_TEXTS_IN_FLIGHT texts, one embedding per text.
export async function embedByBatch(texts: string[]): Promise<number[][]> {
  const batchJob = await withRetries(settings.geminiEmbeddingModel, () =>
    withBatchEmbedLimit(texts.length, async () => {
      let batchJob = await gemini.batches.createEmbeddings({
        model: settings.geminiEmbeddingModel,
        src: {
          inlinedRequests: {
            contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
            config: { outputDimensionality: EMBEDDING_DIMENSIONS },
          },
        },
      });
      while (!BATCH_DONE.has(batchJob.state ?? "")) {
        await sleep(BATCH_POLL_MS);
        batchJob = await gemini.batches.get({ name: batchJob.name! });
      }
      return batchJob;
    }),
  );
  if (batchJob.state !== JobState.JOB_STATE_SUCCEEDED)
    throw new Error(`Gemini batch ${batchJob.name} ended ${batchJob.state}: ${batchJob.error?.message ?? "no reason given"}`);
  return batchJob.dest!.inlinedEmbedContentResponses!.map((inlinedResponse) => inlinedResponse.response!.embedding!.values!);
}

// One embedding per text, in one request.
export async function embedContent(texts: string[]): Promise<number[][]> {
  const response = await withRetries(settings.geminiEmbeddingModel, () =>
    withEmbedContentLimit(texts.length, () =>
      gemini.models.embedContent({
        model: settings.geminiEmbeddingModel,
        contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
        config: { outputDimensionality: EMBEDDING_DIMENSIONS },
      }),
    ),
  );
  return response.embeddings!.map((embedding) => embedding.values!);
}

// converts number from embedding LLM to store in DB
export function toVector(values: number[]): string {
  return `[${values.join(",")}]`;
}

// What's kept of a summary's embedding (jobs.summary_embedding, role_summaries): its first dimensions, which rank jobs
// by summary as the whole embedding does (Gemini's embeddings put the most in the first), in a fraction of the space.
export const SUMMARY_DIMENSIONS = 128;
export const summaryVector = (embedding: number[]) => toVector(embedding.slice(0, SUMMARY_DIMENSIONS));
