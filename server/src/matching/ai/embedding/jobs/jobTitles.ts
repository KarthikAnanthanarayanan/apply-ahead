import { loadUnembeddedJobTitles, saveJobTitleEmbeddings } from "../../../../../../database/queries/jobs.js";
import { embedByBatch } from "../shared/embedWithGemini.js";
import { MAX_TEXTS_IN_FLIGHT } from "./batchEmbedLimiter.js";

// only for clean titles title_embeddings doesn't have
export async function embedJobTitles(cleanTitles: string[] | null = null): Promise<void> {
  for (let after: string | null = null; ;) {
    // one row per clean_title, the database groups them:
    // [
    //   { clean_title: "data analyst" },
    //   { clean_title: "engineer" },
    // ]
    const rows = await loadUnembeddedJobTitles(cleanTitles, after, MAX_TEXTS_IN_FLIGHT); // one batch
    if (rows.length === 0) return;

    // "engineer": the last clean_title of this page, where the next page starts after
    after = rows.at(-1)!.clean_title;

    // sent: [
    //   "task: sentence similarity | query: data analyst",
    //   "task: sentence similarity | query: engineer",
    // ]
    // returns: [
    //   [0.0213, -0.1187, ...],
    //   [0.0871, 0.0034, ...],
    // ]
    const vectors = await embedByBatch(rows.map((row) => `task: sentence similarity | query: ${row.clean_title}`));

    // saves once for all jobs with that clean_title; the first 128 numbers, for halfvec(128):
    // [
    //   { clean_title: "data analyst", embedding: "[0.0213,-0.1187,...]" },
    //   { clean_title: "engineer", embedding: "[0.0871,0.0034,...]" },
    // ]
    await saveJobTitleEmbeddings(
      rows.map((row, i) => ({ clean_title: row.clean_title, embedding: JSON.stringify(vectors[i]!.slice(0, 128)) })),
    );
  }
}
