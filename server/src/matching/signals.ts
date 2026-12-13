import type { JobFacts } from "../jobBoards/ingest/parse/facts.js";
import { baseTitle } from "../jobBoards/ingest/parse/titles.js";

// The one-line summaries whose embeddings roleMatch compares (matchFormula.ts), read from a job's title and facts and
// from each of the user's roles: its title without stage and seniority words (baseTitle) and its level. Nothing here calls an AI model. The model was fitted on these
// as they are: a change to them means retraining and, for a job's, saving every job again (clear jobs.content_hash:
// update jobs set content_hash = null).

// What a summary embedding is made from: a job's (jobSummaryText), or one of a user's roles at the user's grade
// (GRADE_WORDS). The title is normalised (normaliseTitle).
export function summaryText(title: string, level: string): string {
  return `Role: ${baseTitle(title)}. Level: ${level}.`;
}

// The words a summary gives seniority in, by grade (factChecks.ts: personGrade): finer than a level, so a junior and a
// lead read apart from a new starter and a senior.
export const GRADE_WORDS = ["entry", "junior", "mid", "senior", "lead", "executive"] as const;

// What a job's summary embedding is made from: its title and its level (a senior job leading a team or an organisation
// as lead or executive). Jobs alike in both share one text, so one embedding.
export function jobSummaryText(normalisedTitle: string, facts: JobFacts): string {
  const level = facts.leads === "exec" ? "executive" : (facts.leads ?? facts.level ?? "any");
  return summaryText(normalisedTitle, level);
}
