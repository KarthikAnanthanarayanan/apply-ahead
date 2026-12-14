import { baseTitle, type JobFacts } from "../jobBoards/ingest/parse/levelAndPay.js";

// The one-line summaries whose embeddings roleMatch compares (matchFormula.ts). The model was fitted on these as they
// are: a change to them means retraining and, for a job's, saving every job again (update jobs set content_hash = null).

// The words a summary gives seniority in, by grade (personStageAndGrade.ts: personGrade): finer than a level, so a junior
// reads apart from a new starter.
export const GRADE_WORDS = ["entry", "junior", "mid", "senior"] as const;

// Jobs alike in title and level share one text, so one embedding.
export function jobSummaryText(normalisedTitle: string, facts: JobFacts): string {
  return summaryText(normalisedTitle, facts.level ?? "any");
}

// A job's summary (jobSummaryText), or a user's role at their grade (GRADE_WORDS), from a normalised title.
export function summaryText(title: string, level: string): string {
  return `Role: ${baseTitle(title)}. Level: ${level}.`;
}
