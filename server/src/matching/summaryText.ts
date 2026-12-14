import type { JobFacts } from "../jobBoards/ingest/parse/levelAndPay.js";
import { baseTitle } from "../jobBoards/ingest/parse/titleWithoutLevel.js";

// The one-line summaries whose embeddings roleMatch compares (matchFormula.ts). The model was fitted on these as they
// are: a change to them means retraining and, for a job's, saving every job again (update jobs set content_hash = null).

// The words a summary gives seniority in, by grade (personStageAndGrade.ts: personGrade): finer than a level, so a junior and a
// lead read apart from a new starter and a senior.
export const GRADE_WORDS = ["entry", "junior", "mid", "senior", "lead", "executive"] as const;

// Jobs alike in title and level share one text, so one embedding.
export function jobSummaryText(normalisedTitle: string, facts: JobFacts): string {
  const level = facts.leads === "exec" ? "executive" : (facts.leads ?? facts.level ?? "any");
  return summaryText(normalisedTitle, level);
}

// A job's summary (jobSummaryText), or a user's role at their grade (GRADE_WORDS), from a normalised title.
export function summaryText(title: string, level: string): string {
  return `Role: ${baseTitle(title)}. Level: ${level}.`;
}
