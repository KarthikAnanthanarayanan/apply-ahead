import { baseTitle } from "../jobBoards/ingest/parse/levelAndPay.js";

// The one-line summaries whose embeddings roleMatch compares (matchFormula.ts). The model was fitted on these as they
// are: a change to them means retraining and, for a job's, embedding every job's again (update jobs set
// summary_embedding = null): jobs keep theirs while their clean title, level and employment_type stay the same.

// The words a summary gives seniority in, by grade (personStageAndGrade.ts: personGrade): finer than a level, so a junior
// reads apart from a new starter.
export const GRADE_WORDS = ["entry", "junior", "mid", "senior"] as const;

// Built from the job's row when it's embedded (embedJobSummaries). An internship or graduate job (its employment_type)
// whose title and ad name no level is entry level.
export function jobSummaryText(normalisedTitle: string, level: string | undefined, employmentType: string | null): string {
  return summaryText(normalisedTitle, level ?? (employmentType === "internship" || employmentType === "graduate" ? "entry" : "any"));
}

// A job's summary (jobSummaryText), or a user's role at their grade (GRADE_WORDS), from a normalised title.
export function summaryText(title: string, level: string): string {
  return `Role: ${baseTitle(title)}. Level: ${level}.`;
}
