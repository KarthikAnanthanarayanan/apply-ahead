import type { Level } from "../../shared/levels.js";
import type { ResumeProfile } from "./profileSchemas.js";

export type PersonStage = "early" | "final" | "graduated";

export interface PersonFacts {
  level: Level;
  yearsExperience: number | null;
  stage: PersonStage;
}

// Internship or nah
export function personStage(education: ResumeProfile["education"], now: Date, level?: Level): PersonStage {
  if (level === "mid" || level === "senior" || education.every((entry) => entry.completed)) return "graduated";
  return education.some((entry) => !entry.completed && (entry.graduation_year ?? Infinity) > academicYear(now)) ? "early" : "final";
}

// The year the academic year that's on now ends in: from November, when Australian degrees finish, the next one.
export function academicYear(now: Date): number {
  return now.getMonth() >= 10 ? now.getFullYear() + 1 : now.getFullYear();
}

// How senior the person is on the finer scale scoring compares jobs on (scoringSql.ts: JOB_GRADES): entry under a year of
// experience 0 and from a year 1, mid 2, senior 3.
export function personGrade(level: Level, yearsExperience: number | null): number {
  if (level === "entry") return (yearsExperience ?? 0) >= 1 ? 1 : 0;
  return level === "mid" ? 2 : 3;
}
