// Tier 1 refuses (a 429) a batch that takes the running batches past 500,000 tokens, a quarter of their characters:
// 300 of the longest ads (6,000 characters and a title) are about 461,000.
export const MAX_TEXTS_IN_FLIGHT = 300;

let runningTexts = 0; // texts in batches still running
const waiters: (() => void)[] = []; // batches waiting for room

// Runs a batch once its texts fit with those of the batches still running, within MAX_TEXTS_IN_FLIGHT.
export async function withBatchEmbedLimit<T>(texts: number, batch: () => Promise<T>): Promise<T> {
  while (runningTexts + texts > MAX_TEXTS_IN_FLIGHT) {
    await new Promise<void>((resume) => waiters.push(resume)); // wait until a batch finishes; then check again
  }

  runningTexts += texts;

  try {
    return await batch();
  } finally {
    runningTexts -= texts;
    for (const resume of waiters.splice(0)) resume(); // each checks again for room
  }
}
