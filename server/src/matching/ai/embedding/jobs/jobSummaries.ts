import { loadUnembeddedJobSummaries, saveJobSummaryEmbeddings } from "../../../../../../database/queries/jobs.js";
import { embedByBatch } from "../shared/embedWithGemini.js";
import { jobSummaryText } from "../shared/summaryText.js";
import { MAX_TEXTS_IN_FLIGHT } from "./batchEmbedLimiter.js";

// only for jobs that don't have this embedding
export async function embedJobSummaries(cleanTitles: string[] | null = null): Promise<void> {
  for (let after: [string, string] | null = null; ;) {
    // one row per clean_title and level, the database groups them:
    // [
    //   { clean_title: "data analyst", level: "entry" },
    //   { clean_title: "engineer", level: "senior" },
    // ]
    const rows = await loadUnembeddedJobSummaries(cleanTitles, after, MAX_TEXTS_IN_FLIGHT); // one batch
    if (rows.length === 0) return;

    // ["engineer", "senior"]: the last clean_title and level of this page, where the next page starts after
    after = [rows.at(-1)!.clean_title, rows.at(-1)!.level ?? ""];

    // sent: [
    //   "task: sentence similarity | query: Role: data analyst. Level: entry.",
    //   "task: sentence similarity | query: Role: engineer. Level: senior.",
    // ]
    // returns: [
    //   [0.0213, -0.1187, ...],
    //   [0.0871, 0.0034, ...],
    // ]
    const vectors = await embedByBatch(
      rows.map((row) => `task: sentence similarity | query: ${jobSummaryText(row.clean_title, row.level ?? undefined)}`),
    );

    // saves for all jobs with that clean_title and level; the first 128 numbers, for halfvec(128):
    // [
    //   { clean_title: "data analyst", level: "entry", embedding: "[0.0213,-0.1187,...]" },
    //   { clean_title: "engineer", level: "senior", embedding: "[0.0871,0.0034,...]" },
    // ]
    await saveJobSummaryEmbeddings(
      rows.map((row, i) => ({ clean_title: row.clean_title, level: row.level, embedding: JSON.stringify(vectors[i]!.slice(0, 128)) })),
    );
  }
}
