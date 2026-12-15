import { loadUnembeddedJobContents, saveJobContentEmbeddings } from "../../../../../../database/queries/jobs.js";
import { embedInBatches, toVector, type EmbedResult } from "../shared/embedInBatches.js";

// Embeds the content of jobs still without a content embedding (of these content keys, or every job's), once per key,
// and gives each key's embedding to all its jobs. batch: each page in one Batch API request (embedByBatch).
export async function embedJobContents(
  keys: string[] | null = null,
  { page = 200, batch = false } = {},
): Promise<EmbedResult & { missing: number; jobs: number }> {
  const result = { embedded: 0, errors: [] as string[], quotaReached: false, missing: 0, jobs: 0 };
  const wanted = keys === null ? null : [...new Set(keys)];
  for (let after: string | null = null; ;) {
    const rows = await loadUnembeddedJobContents(wanted, after, page);
    if (rows.length === 0) break;
    after = rows.at(-1)!.content_key;
    result.missing += rows.length;
    const contents = rows.flatMap((row) =>
      row.ad ? [{ key: row.content_key, text: embeddingText({ title: row.title, ad: row.ad }) }] : [],
    );
    const done = await embedInBatches(
      contents,
      (content) => content.text,
      async (batchContents, vectors) => {
        result.jobs += await saveJobContentEmbeddings(
          batchContents.map((content, i) => ({ key: content.key, embedding: toVector(vectors[i]!) })),
        );
      },
      "job contents",
      batch ? page : null,
    );
    result.embedded += done.embedded;
    result.errors.push(...done.errors);
    if (done.quotaReached) return { ...result, quotaReached: true };
    if (rows.length < page) break;
  }
  return result;
}

// RETRIEVAL_DOCUMENT: what a job's content embedding (jobs.content_embedding) is of, built from its row: its title with its
// ad (jobs.ad). Its hash is the job's content_key, so jobs alike in both share one embedding.
//   "title: Graduate Nurse | text: About the role ..."
export function embeddingText(job: { title: string; ad: string }): string {
  return `title: ${job.title} | text: ${job.ad}`;
}
