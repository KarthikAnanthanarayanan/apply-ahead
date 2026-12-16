import { loadUnembeddedJobSummaries, saveJobSummaryEmbeddings } from "../../../../../../database/queries/jobs.js";
import { normaliseTitle } from "../../../../../../database/queries/titles.js";
import { embedByBatch } from "../shared/embedWithGemini.js";
import { jobSummaryText } from "../shared/summaryText.js";
import { MAX_TEXTS_IN_FLIGHT } from "./batchEmbedLimiter.js";

// only for jobs that don't have this embedding
export async function embedJobSummaries(cleanTitles: string[] | null = null): Promise<void> {
  for (let after: string | null = null; ; ) {
    // [
    //   { title: "Graduate Data Analyst", clean_title: "data analyst", level: "entry" },
    //   { title: "Data Analyst – Sydney", clean_title: "data analyst", level: "entry" },
    //   { title: "Senior Engineer", clean_title: "engineer", level: "senior" },
    // ]
    const rows = await loadUnembeddedJobSummaries(cleanTitles, after, MAX_TEXTS_IN_FLIGHT); // one batch
    if (rows.length === 0) return;

    // "engineer": the last clean_title of this page, where the next page starts after
    after = rows.at(-1)!.clean_title;

    // Map {
    //   "Role: data analyst. Level: entry." → [
    //     { title: "Graduate Data Analyst", clean_title: "data analyst", level: "entry" },
    //     { title: "Data Analyst – Sydney", clean_title: "data analyst", level: "entry" },
    //   ],
    //   "Role: engineer. Level: senior." → [
    //     { title: "Senior Engineer", clean_title: "engineer", level: "senior" },
    //   ],
    // }
    const summaries = Map.groupBy(rows, (row) => jobSummaryText(normaliseTitle(row.title), row.level ?? undefined));

    // sent: [
    //   "task: sentence similarity | query: Role: data analyst. Level: entry.",
    //   "task: sentence similarity | query: Role: engineer. Level: senior.",
    // ]
    // returns: [
    //   [0.0213, -0.1187, ...],
    //   [0.0871, 0.0034, ...],
    // ]
    const vectors = await embedByBatch([...summaries.keys()].map((summary) => `task: sentence similarity | query: ${summary}`));

    // [
    //   [
    //     { title: "Graduate Data Analyst", clean_title: "data analyst", level: "entry" },
    //     { title: "Data Analyst – Sydney", clean_title: "data analyst", level: "entry" },
    //   ],
    //   [
    //     { title: "Senior Engineer", clean_title: "engineer", level: "senior" },
    //   ],
    // ]: the jobs of each summary, in the same order as vectors
    const groups = [...summaries.values()];

    // [
    //   { clean_title: "data analyst", level: "entry", embedding: "[0.0213,-0.1187,...]" },
    //   { clean_title: "data analyst", level: "entry", embedding: "[0.0213,-0.1187,...]" },
    //   { clean_title: "engineer", level: "senior", embedding: "[0.0871,0.0034,...]" },
    // ]
    const saved = [];
    for (let i = 0; i < groups.length; i++) {
      // "[0.0213,-0.1187,...]": the first 128 numbers, as text, for halfvec(128)
      const embedding = JSON.stringify(vectors[i]!.slice(0, 128));
      for (const job of groups[i]!) saved.push({ clean_title: job.clean_title, level: job.level, embedding });
    }
    await saveJobSummaryEmbeddings(saved);
  }
}
