import { loadUnembeddedJobContents, saveJobContentEmbeddings } from "../../../../../../database/queries/jobs.js";
import { embedByBatch, toVector } from "../shared/embedWithGemini.js";

const PAGE = 2000; // content keys embedded in one Batch API request

// Embeds the content of jobs without a content embedding (of these content keys, or every job's), once per key, and gives each key's embedding to all its jobs with that content hash
export async function embedJobContents(keys: string[] | null = null): Promise<void> {
  let after: string | null = null; // the last content_key done: each page starts after it
  while (true) {
    const rows = await loadUnembeddedJobContents(keys, after, PAGE); // get the next up to 2,000 unembedded ads from the database
    if (rows.length === 0) return;
    after = rows.at(-1)!.content_key; // rows is overwritten and this line overwrites after
    const vectors = await embedByBatch(rows.map((row) => `title: ${row.title} | text: ${row.ad}`)); // "title: Graduate Nurse | text: About the role ..."
    await saveJobContentEmbeddings(rows.map((row, i) => ({ key: row.content_key, embedding: toVector(vectors[i]!) }))); // saves for all jobs with that content_key
  }
}
