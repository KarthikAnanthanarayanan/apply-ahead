import { embedJobContents } from "./jobContents.js";
import { embedJobSummaries } from "./jobSummaries.js";
import { embedJobTitles } from "./jobTitles.js";

// Embeds every job's content, summary and title not embedded yet, into jobs and title_embeddings, through Gemini's Batch API (nightly).
export async function embedJobs(): Promise<void> {
  await Promise.all([embedJobContents(), embedJobSummaries(), embedJobTitles()]);
}
