import { baseTitle } from "../../../../jobBoards/ingest/parse/levelAndPay.js";

// The one-line summaries whose embeddings roleMatch compares (matchFormula.ts). The model was fitted on these as they
// are: a change to them means retraining and, for a job's, embedding every job's again (update jobs set
// summary_embedding = null): jobs keep theirs while their clean title and level stay the same.

// The words a summary gives seniority in, by grade (personStageAndGrade.ts: personGrade): finer than a level, so a junior
// reads apart from a new starter.
export const GRADE_WORDS = ["entry", "junior", "mid", "senior"] as const;

// Built from the job's clean title and level when it's embedded (embedJobSummaries). Jobs alike in both share one text,
// so one embedding.
export function jobSummaryText(cleanTitle: string, level: string | undefined): string {
  return summaryText(cleanTitle, level ?? "any");
}

// A job's summary (jobSummaryText), or a user's role at their grade (GRADE_WORDS), from a normalised title.
export function summaryText(title: string, level: string): string {
  return `Role: ${baseTitle(title)}. Level: ${level}.`;
}

// The instruction role and job summaries and titles are embedded with, so a role's compares with a job's.
export function similarityText(text: string): string {
  return `task: sentence similarity | query: ${text}`;
}
