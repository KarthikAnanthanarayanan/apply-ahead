import { setTimeout as sleep } from "node:timers/promises";
import { JobState } from "@google/genai";
import { gemini, withRetries } from "../../setup/geminiClient.js";
import { withEmbeddingLimit } from "./embeddingLimiter.js";
import { settings } from "../../../../../../database/env.js";

const EMBEDDING_DIMENSIONS = 768; // the vector(768) columns; gemini-embedding-2 returns these unit length

const BATCH_POLL_MS = 30_000;
const MAX_FAILED_CHECKS = 10;
const BATCH_DONE = new Set<string>([
  JobState.JOB_STATE_SUCCEEDED,
  JobState.JOB_STATE_FAILED,
  JobState.JOB_STATE_CANCELLED,
  JobState.JOB_STATE_EXPIRED,
]);

// Gemini's Batch API: half the price of embedContent, answered within minutes to hours, so only nightly work waits on it.
export async function embedByBatch(texts: string[]): Promise<number[][]> {
  let batchJob = await gemini.batches.createEmbeddings({
    model: settings.geminiEmbeddingModel,
    src: {
      inlinedRequests: {
        contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
        config: { outputDimensionality: EMBEDDING_DIMENSIONS },
      },
    },
  });
  // The batch is paid for once created: a failed check is tried again, rather than abandoning it, until checks have
  // failed MAX_FAILED_CHECKS times in a row.
  for (let failedChecks = 0; !BATCH_DONE.has(batchJob.state ?? ""); ) {
    await sleep(BATCH_POLL_MS);
    try {
      batchJob = await gemini.batches.get({ name: batchJob.name! });
      failedChecks = 0;
    } catch (err) {
      if (++failedChecks >= MAX_FAILED_CHECKS) throw err;
      console.warn(`Checking Gemini batch ${batchJob.name} failed, checking again: ${(err as Error).message}`);
    }
  }
  if (batchJob.state !== JobState.JOB_STATE_SUCCEEDED)
    throw new Error(`Gemini batch ${batchJob.name} ended ${batchJob.state}: ${batchJob.error?.message ?? "no reason given"}`);
  return batchJob.dest!.inlinedEmbedContentResponses!.map((inlinedResponse) => inlinedResponse.response!.embedding!.values!);
}

// One embedding per text, in one request.
export async function embedContent(texts: string[]): Promise<number[][]> {
  const response = await withRetries(settings.geminiEmbeddingModel, () =>
    withEmbeddingLimit(texts.length, () =>
      gemini.models.embedContent({
        model: settings.geminiEmbeddingModel,
        contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
        config: { outputDimensionality: EMBEDDING_DIMENSIONS },
      }),
    ),
  );
  return response.embeddings!.map((embedding) => embedding.values!);
}
