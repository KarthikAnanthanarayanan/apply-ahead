import { loadUnembeddedJobContents, saveJobContentEmbeddings } from "../../../../../../database/queries/jobs.js";
import { embedByBatch, toVector } from "../shared/embedWithGemini.js";

const PAGE = 2000; // content keys embedded in one Batch API request

// Embeds the content of jobs without a content embedding (of these content keys, or every job's), once per key, and gives
// each key's embedding to all its jobs.
export async function embedJobContents(keys: string[] | null = null): Promise<void> {
  for (let after: string | null = null; ; ) {
    const rows = await loadUnembeddedJobContents(keys, after, PAGE);
    if (rows.length === 0) return;
    after = rows.at(-1)!.content_key;
    // "title: Graduate Nurse | text: About the role ...", whose hash is the jobs' content_key (savedJobData.ts)
    const vectors = await embedByBatch(rows.map((row) => `title: ${row.title} | text: ${row.ad}`));
    await saveJobContentEmbeddings(rows.map((row, i) => ({ key: row.content_key, embedding: toVector(vectors[i]!) })));
  }
}
