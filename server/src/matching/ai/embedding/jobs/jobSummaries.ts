import { loadUnembeddedJobSummaries, saveJobSummaryEmbeddings } from "../../../../../../database/queries/jobs.js";
import { normaliseTitle } from "../../../../../../database/queries/titles.js";
import { embedInBatches, summaryVector, type EmbedResult } from "../shared/embedInBatches.js";
import { jobSummaryText } from "../shared/summaryText.js";

// Embeds the summaries of jobs still without a summary embedding (of jobs with these clean titles, or every job), once
// each, and gives each summary's embedding to all its jobs. A summary is built from the job's row (jobSummaryText), and
// embedded as role summaries are (profileSummaries.ts), so the two compare. page: clean titles a page.
export async function embedJobSummaries(
  cleanTitles: string[] | null = null,
  { page = 500, batch = false } = {},
): Promise<EmbedResult & { missing: number; jobs: number }> {
  const result = { embedded: 0, errors: [] as string[], quotaReached: false, missing: 0, jobs: 0 };
  const wanted = cleanTitles === null ? null : [...new Set(cleanTitles)];
  for (let after: string | null = null; ;) {
    const rows = await loadUnembeddedJobSummaries(wanted, after, page);
    if (rows.length === 0) break;
    after = rows.at(-1)!.clean_title;
    const summaries = Map.groupBy(rows, (row) => jobSummaryText(normaliseTitle(row.title), row.level ?? undefined));
    result.missing += summaries.size;
    const done = await embedInBatches(
      [...summaries.keys()],
      (summary) => `task: sentence similarity | query: ${summary}`,
      async (batchSummaries, vectors) => {
        result.jobs += await saveJobSummaryEmbeddings(
          batchSummaries.flatMap((summary, i) =>
            summaries.get(summary)!.map(({ title: _, ...key }) => ({ ...key, embedding: summaryVector(vectors[i]!) })),
          ),
        );
      },
      "job summaries",
      batch ? page : null,
    );
    result.embedded += done.embedded;
    result.errors.push(...done.errors);
    if (done.quotaReached) return { ...result, quotaReached: true };
  }
  return result;
}
