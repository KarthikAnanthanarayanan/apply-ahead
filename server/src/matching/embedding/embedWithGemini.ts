import { setTimeout as sleep } from "node:timers/promises";
import { JobState } from "@google/genai";
import {
  geminiClient,
  checkDailyQuota,
  markDailyQuotaUsedUp,
  GeminiBusyError,
  retryAfterMs,
  retryDelayMs,
} from "../gemini/geminiClient.js";
import { settings } from "../../../../database/env.js";
import { errorMessage } from "../../errorMessage.js";

const EMBEDDING_DIMENSIONS = 768; // the vector(768) columns; gemini-embedding-2 returns these unit length
const MAX_EMBED_TEXTS = 100; // the most contents one embedContent request accepts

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
      console.warn(`Checking Gemini batch ${batchJob.name} failed, checking again: ${errorMessage(err)}`);
    }
  }
  if (batchJob.state !== JobState.JOB_STATE_SUCCEEDED)
    throw new Error(`Gemini batch ${batchJob.name} ended ${batchJob.state}: ${batchJob.error?.message ?? "no reason given"}`);
  const vectors = (batchJob.dest?.inlinedEmbedContentResponses ?? []).map(
    (inlinedResponse) => inlinedResponse.response?.embedding?.values ?? [],
  );
  return checked(vectors, texts, `Gemini batch ${batchJob.name}`);
}

const RATE_WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 4;

// The embedding requests sent in the last minute, oldest first.
const sent: { at: number; count: number }[] = [];

// Background work leaves a fifth of a per-minute limit for requests a user is waiting on.
const usableLimit = (limit: number, onDemand: boolean) => (onDemand ? limit : Math.max(1, limit - Math.ceil(limit * 0.2)));

// One embedding per text, in one request: paced under GEMINI_EMBED_TEXTS_PER_MINUTE, sent holding a slot
// (withGeminiSlot), and retried with backoff while Gemini is busy.
export async function embedContent(texts: string[], onDemand: boolean): Promise<number[][]> {
  const gemini = geminiClient();
  const perMinute = settings.geminiEmbedTextsPerMinute;
  const limit = usableLimit(perMinute, onDemand);
  for (let attempt = 1; ; attempt++) {
    checkDailyQuota("embedding");
    try {
      // An empty window always has room, so a request bigger than the limit still goes.
      for (;;) {
        const now = Date.now();
        while (sent.length > 0 && sent[0]!.at <= now - RATE_WINDOW_MS) sent.shift();
        const used = sent.reduce((sum, entry) => sum + entry.count, 0);
        if (used === 0 || used + texts.length <= limit) {
          sent.push({ at: now, count: texts.length });
          break;
        }
        await sleep(sent[0]!.at + RATE_WINDOW_MS - now + 100);
      }
      // The slot is held for the request only, not the backoff, so a waiting request doesn't block others.
      const response = await withGeminiSlot(
        () =>
          gemini.models.embedContent({
            model: settings.geminiEmbeddingModel,
            contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
            config: { outputDimensionality: EMBEDDING_DIMENSIONS },
          }),
        onDemand,
      );
      return checked(
        (response.embeddings ?? []).map((e) => e.values ?? []),
        texts,
        "Gemini",
      );
    } catch (err) {
      if (!(err instanceof GeminiBusyError)) throw err;
      // A rejected request counts against the per-minute limit too, so fill the window and leave it to clear.
      sent.push({ at: Date.now(), count: perMinute });
      if (err.daily) throw markDailyQuotaUsedUp("embedding");
      if (attempt === MAX_ATTEMPTS) throw err;
      await sleep(retryDelayMs(attempt, retryAfterMs(err.body)));
    }
  }
}

function checked(vectors: number[][], texts: string[], source: string): number[][] {
  if (vectors.length !== texts.length || vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
    throw new Error(`${source} returned ${vectors.length} embeddings for ${texts.length} texts`);
  }
  return vectors;
}

export function embedBatchSize(onDemand: boolean): number {
  return onDemand ? MAX_EMBED_TEXTS : Math.min(MAX_EMBED_TEXTS, usableLimit(settings.geminiEmbedTextsPerMinute, false));
}

// Embedding requests only: generation waits in its own line (gemini/generate.ts).
export const MAX_IN_FLIGHT = 12; // embedding requests to the Gemini API at once
export const RESERVED_FOR_ON_DEMAND = 2; // of which these are always open for on demand

const BACKGROUND_LIMIT = MAX_IN_FLIGHT - RESERVED_FOR_ON_DEMAND;
let inFlight = 0;
const waitingOnDemand: (() => void)[] = [];
const waitingBackground: (() => void)[] = [];

// onDemand: a user is waiting on the request.
export async function withGeminiSlot<T>(request: () => Promise<T>, onDemand: boolean): Promise<T> {
  const limit = onDemand ? MAX_IN_FLIGHT : BACKGROUND_LIMIT;
  const waiting = onDemand ? waitingOnDemand : waitingBackground;
  if (inFlight < limit && waiting.length === 0) inFlight++;
  else await new Promise<void>((resolve) => waiting.push(resolve)); // the finally below counts it in flight before waking it
  try {
    return await request();
  } finally {
    inFlight--;
    const next =
      inFlight < MAX_IN_FLIGHT && waitingOnDemand.length > 0
        ? waitingOnDemand.shift()
        : inFlight < BACKGROUND_LIMIT
          ? waitingBackground.shift()
          : undefined;
    if (next) {
      inFlight++;
      next();
    }
  }
}
