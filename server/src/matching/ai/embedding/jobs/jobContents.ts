import { loadUnembeddedJobContents, saveJobContentEmbeddings } from "../../../../../../database/queries/jobs.js";
import { embedByBatch, toVector } from "../shared/embedWithGemini.js";
import { MAX_TEXTS_IN_FLIGHT } from "./batchEmbedLimiter.js";

// Embeds the content of jobs without a content embedding (of these content keys, or every job's), once per key, and gives each key's embedding to all its jobs with that content hash
export async function embedJobContents(keys: string[] | null = null): Promise<void> {
  let after: string | null = null; // the last content_key done: each page starts after it
  while (true) {
    const rows = await loadUnembeddedJobContents(keys, after, MAX_TEXTS_IN_FLIGHT); // get the next up to 300 unembedded ads from the database: one batch
    if (rows.length === 0) return;
    after = rows.at(-1)!.content_key; // rows is overwritten and this line overwrites after
    const vectors = await embedByBatch(rows.map((row) => `title: ${row.title} | text: ${row.ad}`)); // "title: Graduate Nurse | text: About the role ..."
    await saveJobContentEmbeddings(rows.map((row, i) => ({ key: row.content_key, embedding: toVector(vectors[i]!) }))); // saves for all jobs with that content_key
  }
}
