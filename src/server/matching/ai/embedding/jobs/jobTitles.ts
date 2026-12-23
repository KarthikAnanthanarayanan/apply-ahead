import { loadUnembeddedJobTitles, saveJobTitleEmbeddings } from "../../../../../database/queries/jobBoards/ingest/jobs.js";
import { embedByBatch } from "../shared/embedWithGemini.js";
import { similarityText } from "../shared/summaryText.js";
import { MAX_TEXTS_IN_FLIGHT } from "./batchEmbedLimiter.js";

// Embeds the jobs' clean titles ("Graduate Data Analyst" -> "data analyst") title_embeddings doesn't have yet.
export async function embedJobTitles(cleanTitles: string[] | null = null): Promise<void> {
  let after: string | null = null; // the last clean_title done: the next page starts after it
  while (true) {
    const rows = await loadUnembeddedJobTitles(cleanTitles, after, MAX_TEXTS_IN_FLIGHT); // one batch

    if (rows.length === 0) return;
    after = rows.at(-1)!.clean_title;
    const vectors = await embedByBatch(rows.map((row) => similarityText(row.clean_title)));

    await saveJobTitleEmbeddings(
      rows.flatMap((row, i) => (vectors[i] ? { clean_title: row.clean_title, embedding: JSON.stringify(vectors[i].slice(0, 128)) } : [])), // halfvec(128): the first dimensions rank as the whole does
    );
  }
}
