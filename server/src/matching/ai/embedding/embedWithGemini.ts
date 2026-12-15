import { setTimeout as sleep } from "node:timers/promises";
import { JobState } from "@google/genai";
import { geminiClient, withRetriesAndFallback } from "../setup/geminiClient.js";
import { RateLimiter } from "../setup/rateLimiter.js";
import { settings } from "../../../../../database/env.js";

const EMBEDDING_DIMENSIONS = 768; // the vector(768) columns; gemini-embedding-2 returns these unit length
const MAX_EMBED_TEXTS = 100; // the most contents one embedContent request accepts
const MAX_IN_FLIGHT = 12;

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
  const gemini = geminiClient();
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
  const vectors = (batchJob.dest?.inlinedEmbedContentResponses ?? []).map(
    (inlinedResponse) => inlinedResponse.response?.embedding?.values ?? [],
  );
  return checked(vectors, texts, `Gemini batch ${batchJob.name}`);
}

const embeddingLimiter = new RateLimiter(() => ({ maxInFlight: MAX_IN_FLIGHT, perMinute: settings.geminiEmbedTextsPerMinute }));

// One embedding per text, in one request. onDemand is unused: requests wait first come, first served.
export async function embedContent(texts: string[], onDemand: boolean): Promise<number[][]> {
  const response = await withRetriesAndFallback([settings.geminiEmbeddingModel], (model) =>
    embeddingLimiter.run(
      () =>
        geminiClient().models.embedContent({
          model,
          contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
          config: { outputDimensionality: EMBEDDING_DIMENSIONS },
        }),
      texts.length,
    ),
  );
  return checked(
    (response.embeddings ?? []).map((e) => e.values ?? []),
    texts,
    "Gemini",
  );
}

function checked(vectors: number[][], texts: string[], source: string): number[][] {
  if (vectors.length !== texts.length || vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
    throw new Error(`${source} returned ${vectors.length} embeddings for ${texts.length} texts`);
  }
  return vectors;
}

// At most a minute's texts, so a request always fits in the limiter's window. onDemand is unused.
export function embedBatchSize(onDemand: boolean): number {
  return Math.min(MAX_EMBED_TEXTS, settings.geminiEmbedTextsPerMinute);
}
