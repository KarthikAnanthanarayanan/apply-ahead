// Texts in the batches running at once, and so in one batch. Tier 1 refuses (a 429 when it's created) a batch that would
// take the embedding model's running batches past 500,000 tokens, counting a quarter of each text's characters, and
// counts a batch until it finishes: 300 of the longest ads (6,000 characters and a title) come to about 461,000.
export const MAX_TEXTS_IN_FLIGHT = 300;

const runningTexts: number[] = []; // the texts of each batch still running
const waiters: (() => void)[] = []; // batches waiting for room

// limiter for batch api for embedding parts of jobs: runs a batch once its texts fit in MAX_TEXTS_IN_FLIGHT with those still running
export async function withBatchEmbedLimit<T>(texts: number, batch: () => Promise<T>): Promise<T> {
  while (runningTexts.reduce((sum, running) => sum + running, 0) + texts > MAX_TEXTS_IN_FLIGHT) {
    await new Promise<void>((resume) => waiters.push(resume)); // wait until a batch finishes; then check again
  }

  runningTexts.push(texts);

  try {
    return await batch();
  } finally {
    runningTexts.splice(runningTexts.indexOf(texts), 1);
    for (const resume of waiters.splice(0)) resume();
  }
}
