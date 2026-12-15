import type { Level } from "../../shared/levels.js";
import type { ResumeProfile } from "./profileSchemas.js";

// What a profile shows that jobs' facts (jobFacts) are compared with, for the notYourLevel feature. Experience is never a
// requirement: a job asking for more years is only graded lower, by its level.

export type PersonStage = "early" | "final" | "graduated";

export interface PersonFacts {
  level: Level;
  yearsExperience: number | null;
  stage: PersonStage;
}

const SCHOOL =
  /\b(HSC|VCE|ATAR|QCE|WACE|SACE|TCE|NTCET|high school|higher school certificate|certificate of education|secondary|year 12)\b/i;
// Study that doesn't make someone a student for internships and graduate programs: a trade or vocational certificate
// (an apprentice's Certificate III), a short professional course, or an apprenticeship or traineeship itself.
const NOT_STUDENT_STUDY = /\b(certificate (i{1,3}|iv|[1-4])|professional certificate|apprenticeship|traineeship)\b/i;

// A person's stage from their tertiary qualifications: early while one in progress ends after the current academic year
// (or gives no year), final-year while it ends in it, graduated with none in progress. School, trade and short courses
// don't count (NOT_STUDENT_STUDY), and nor does study beside a career: someone mid-level or senior is judged as working.
export function personStage(education: ResumeProfile["education"], now: Date, level?: Level): PersonStage {
  if (level === "mid" || level === "senior") return "graduated";
  const studying = education.filter(
    (entry) => !entry.completed && !SCHOOL.test(entry.qualification) && !NOT_STUDENT_STUDY.test(entry.qualification),
  );
  if (studying.length === 0) return "graduated";
  const ends = studying.map((entry) => entry.graduation_year ?? Infinity);
  return Math.min(...ends) <= academicYear(now) ? "final" : "early";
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
