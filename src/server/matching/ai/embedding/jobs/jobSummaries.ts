import { loadUnembeddedJobSummaries, saveJobSummaryEmbeddings } from "../../../../../database/queries/jobBoards/ingest/jobs.js";
import { embedByBatch } from "../shared/embedWithGemini.js";
import { jobSummaryText, similarityText } from "../shared/summaryText.js";
import { MAX_TEXTS_IN_FLIGHT } from "./batchEmbedLimiter.js";

// Embeds the summaries ("Role: data analyst. Level: entry.") of clean titles and levels without a summary embedding,
// saved to every job with both.
export async function embedJobSummaries(cleanTitles: string[] | null = null): Promise<void> {
  let after: [string, string] | null = null; // the last [clean_title, level or ""] done: the next page starts after it
  while (true) {
    const rows = await loadUnembeddedJobSummaries(cleanTitles, after, MAX_TEXTS_IN_FLIGHT); // one batch

    if (rows.length === 0) return;
    after = [rows.at(-1)!.clean_title, rows.at(-1)!.level ?? ""];
    const vectors = await embedByBatch(rows.map((row) => similarityText(jobSummaryText(row.clean_title, row.level ?? undefined))));

    await saveJobSummaryEmbeddings(
      rows.flatMap((row, i) =>
        vectors[i] ? { clean_title: row.clean_title, level: row.level, embedding: JSON.stringify(vectors[i].slice(0, 128)) } : [],
      ), // halfvec(128): the first dimensions rank as the whole does
    );
  }
}
