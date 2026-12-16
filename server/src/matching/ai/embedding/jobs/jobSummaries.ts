import { loadUnembeddedJobSummaries, saveJobSummaryEmbeddings } from "../../../../../../database/queries/jobs.js";
import { normaliseTitle } from "../../../../../../database/queries/titles.js";
import { embedByBatch, summaryVector } from "../shared/embedWithGemini.js";
import { jobSummaryText } from "../shared/summaryText.js";
import { MAX_TEXTS_IN_FLIGHT } from "./batchEmbedLimiter.js";

// Embeds the summaries of jobs without a summary embedding (of jobs with these clean titles, or every job), once each, and
// gives each summary's embedding to all its jobs. A summary is built from the job's row (jobSummaryText), and embedded as
// role summaries are (profileSummaries.ts), so the two compare.
export async function embedJobSummaries(cleanTitles: string[] | null = null): Promise<void> {
  for (let after: string | null = null; ; ) {
    const rows = await loadUnembeddedJobSummaries(cleanTitles, after, MAX_TEXTS_IN_FLIGHT); // one batch
    if (rows.length === 0) return;
    after = rows.at(-1)!.clean_title;
    const summaries = Map.groupBy(rows, (row) => jobSummaryText(normaliseTitle(row.title), row.level ?? undefined));
    const vectors = await embedByBatch([...summaries.keys()].map((summary) => `task: sentence similarity | query: ${summary}`));
    await saveJobSummaryEmbeddings(
      [...summaries.values()].flatMap((jobs, i) =>
        jobs.map(({ clean_title, level }) => ({ clean_title, level, embedding: summaryVector(vectors[i]!) })),
      ),
    );
  }
}
