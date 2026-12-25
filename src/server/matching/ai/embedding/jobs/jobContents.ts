import { loadUnembeddedJobContents, saveJobContentEmbeddings } from "../../../../../database/queries/jobBoards/ingest/jobs.js";
import { embedByBatch } from "../shared/embedWithGemini.js";
import { MAX_TEXTS_IN_FLIGHT } from "./batchEmbedLimiter.js";

// Embeds the ads ("title: Graduate Data Analyst | text: About the role ...") of content keys without a content embedding,
// saved to every job with that key.
export async function embedJobContents(): Promise<void> {
  let after: string | null = null; // the last content_key done: the next page starts after it
  while (true) {
    const rows = await loadUnembeddedJobContents(after, MAX_TEXTS_IN_FLIGHT); // one batch

    if (rows.length === 0) return;
    after = rows.at(-1)!.content_key;
    const vectors = await embedByBatch(rows.map((row) => `title: ${row.title} | text: ${row.ad}`));

    await saveJobContentEmbeddings(
      rows.flatMap((row, i) => (vectors[i] ? { content_key: row.content_key, embedding: JSON.stringify(vectors[i].slice(0, 128)) } : [])),
    );
  }
}
