import { embedJobContents } from "./jobContents.js";
import { embedJobSummaries } from "./jobSummaries.js";
import { embedJobTitles } from "./jobTitles.js";

// Embeds every job's content, summary and title that isn't embedded yet, through Gemini's Batch API (nightly).
export async function embedJobs(): Promise<void> {
  const contents = await embedJobContents(null, { page: 2000, batch: true });
  console.log(`Embedded ${contents.embedded}/${contents.missing} job contents, for ${contents.jobs} jobs`);
  const summaries = await embedJobSummaries(null, { page: 5000, batch: true });
  console.log(`Embedded ${summaries.embedded}/${summaries.missing} job summaries, for ${summaries.jobs} jobs`);
  console.log(`Embedded ${await embedJobTitles(5000)} job titles`);
  const errors = [...contents.errors, ...summaries.errors];
  if (errors.length > 0) throw new Error(errors.join("\n"));
}
