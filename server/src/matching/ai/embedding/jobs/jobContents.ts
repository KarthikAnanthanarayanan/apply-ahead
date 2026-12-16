import { loadUnembeddedJobContents, saveJobContentEmbeddings } from "../../../../../../database/queries/jobs.js";
import { embedByBatch } from "../shared/embedWithGemini.js";
import { MAX_TEXTS_IN_FLIGHT } from "./batchEmbedLimiter.js";

// only for jobs that don't have this embedding
export async function embedJobContents(contentKeys: string[] | null = null): Promise<void> {
  for (let after: string | null = null; ;) {
    // one row per content_key, the database picks a job for each:
    // [
    //   { content_key: "3f9a…", title: "Graduate Data Analyst", ad: "About the role ..." },
    //   { content_key: "b27c…", title: "Senior Engineer", ad: "We're hiring ..." },
    // ]
    const rows = await loadUnembeddedJobContents(contentKeys, after, MAX_TEXTS_IN_FLIGHT); // one batch
    if (rows.length === 0) return;

    // "b27c…": the last content_key of this page, where the next page starts after
    after = rows.at(-1)!.content_key;

    // sent: [
    //   "title: Graduate Data Analyst | text: About the role ...",
    //   "title: Senior Engineer | text: We're hiring ...",
    // ]
    // returns: [
    //   [0.0213, -0.1187, ...],
    //   [0.0871, 0.0034, ...],
    // ]
    const vectors = await embedByBatch(rows.map((row) => `title: ${row.title} | text: ${row.ad}`));

    // saves for all jobs with that content_key:
    // [
    //   { content_key: "3f9a…", embedding: "[0.0213,-0.1187,...]" },
    //   { content_key: "b27c…", embedding: "[0.0871,0.0034,...]" },
    // ]
    await saveJobContentEmbeddings(rows.map((row, i) => ({ content_key: row.content_key, embedding: JSON.stringify(vectors[i]) })));
  }
}
