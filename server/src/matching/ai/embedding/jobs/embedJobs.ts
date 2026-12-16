import { embedJobContents } from "./jobContents.js";
import { embedJobSummaries } from "./jobSummaries.js";
import { embedJobTitles } from "./jobTitles.js";

// Embeds every job's content, summary and title that isn't embedded yet, through Gemini's Batch API (nightly).
export async function embedJobs(): Promise<void> {
  const contents = await embedJobContents(null, { page: 2000, batch: true });
  const summaries = await embedJobSummaries(null, { page: 5000, batch: true });
  await embedJobTitles(5000);
  const errors = [...contents.errors, ...summaries.errors];
  if (errors.length > 0) throw new Error(errors.join("\n"));
}
