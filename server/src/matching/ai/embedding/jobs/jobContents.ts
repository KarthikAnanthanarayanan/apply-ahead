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
    const vectors = await embedByBatch(rows.map(embeddingText));
    await saveJobContentEmbeddings(rows.map((row, i) => ({ key: row.content_key, embedding: toVector(vectors[i]!) })));
  }
}

// RETRIEVAL_DOCUMENT: what a job's content embedding (jobs.content_embedding) is of, built from its row: its title with its
// ad (jobs.ad). Its hash is the job's content_key, so jobs alike in both share one embedding.
//   "title: Graduate Nurse | text: About the role ..."
export function embeddingText(job: { title: string; ad: string }): string {
  return `title: ${job.title} | text: ${job.ad}`;
}
