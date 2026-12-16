import { settings } from "../../../../../../database/env.js";

let enqueuedTokens = 0; // tokens of this process's batches Gemini hasn't finished
const waiters: (() => void)[] = []; // batches waiting for room

// Creates a Batch API embedding batch and waits for its answer once its tokens fit in GEMINI_BATCH_ENQUEUED_TOKENS with
// those of the batches still running. Gemini refuses a batch that doesn't fit with a 429 when it's created, and counts
// a running batch's tokens until it finishes or is cancelled.
export async function withBatchEmbedLimit<T>(tokens: number, batch: () => Promise<T>): Promise<T> {
  while (enqueuedTokens > 0 && enqueuedTokens + tokens > settings.geminiBatchEnqueuedTokens) {
    await new Promise<void>((resume) => waiters.push(resume));
  }

  enqueuedTokens += tokens;

  try {
    return await batch();
  } finally {
    enqueuedTokens -= tokens;
    for (const resume of waiters.splice(0)) resume();
  }
}

// The tokens Gemini counts a text as against the limit: a quarter of its UTF-8 bytes, not what countTokens says (measured on
// 2026-12-16 with job ads: a batch of 1,980,417 characters went in, one of 2,013,402 was refused, at countTokens 371,486
// and 377,547, against Tier 1's 500,000).
export const batchTokens = (text: string) => Math.ceil(Buffer.byteLength(text) / 4);
