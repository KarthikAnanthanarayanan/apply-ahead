import { baseTitle } from "../../../../jobBoards/ingest/parse/levelAndPay.js";

// The one-line summaries whose embeddings roleMatch compares (matchFormula.ts). The model was fitted on these as they
// are: a change to them means retraining and, for a job's, embedding every job's again (update jobs set
// summary_embedding = null): jobs keep theirs while their clean title and level stay the same.

// The words a summary gives seniority in, by grade (personStageAndGrade.ts: personGrade): finer than a level, so a junior
// reads apart from a new starter.
export const GRADE_WORDS = ["entry", "junior", "mid", "senior"] as const;

// Built from the job's row when it's embedded (embedJobSummaries): its title and level (jobs.level). Jobs alike in
// clean title and level share one text, so one embedding.
export function jobSummaryText(normalisedTitle: string, level: string | undefined): string {
  return summaryText(normalisedTitle, level ?? "any");
}

// A job's summary (jobSummaryText), or a user's role at their grade (GRADE_WORDS), from a normalised title.
export function summaryText(title: string, level: string): string {
  return `Role: ${baseTitle(title)}. Level: ${level}.`;
}

// gemini-embedding-2 takes no task type: the task is a prefix on the text instead (ai.google.dev/gemini-api/docs/embeddings,
// "Task types with Embeddings 2"). Each prefix stands for the task type gemini-embedding-001 would be given: this one,
// the profile's (profiles/profileText.ts: embedProfile) and a job's content (jobs/jobContents.ts: embeddingText).

// SEMANTIC_SIMILARITY, the same on both sides: job summaries (jobs.summary_embedding) and the summaries of the roles
// users want (role_summaries), each a one-line summary (summaryText).
//   "task: sentence similarity | query: Role: backend engineer. Level: senior."
export function similarityText(text: string): string {
  return `task: sentence similarity | query: ${text}`;
}
