import { z } from "zod";
import { LEVELS } from "../../shared/levels.js";

// Trimmed, on one line: control characters, line breaks and broken unicode become spaces.
const text = z
  .string()
  .overwrite((value) => value.replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]+/gu, " "))
  .trim();

const education = z.object({
  qualification: text,
  institution: text.nullable(),
  graduation_year: z.number().int().min(1950).max(2100).nullable(),
  completed: z.boolean(), // false while they're still studying, when graduation_year is the year they expect to finish
});
const role = z.object({
  title: text,
  company: text.nullable(),
  start: text.nullable(), // "YYYY-MM", or "YYYY" when the resume gives only the year
  end: text.nullable(), // null when it's the current role
  highlights: z.array(text),
});
const project = z.object({ name: text, description: text, tools: z.array(text) });

// Gemini's reading of a resume, as it's asked for it (with the most entries of each list) and saved to resumes.gemini_profile.
export const ResumeProfileSchema = z.object({
  summary: text,
  level: z.enum(LEVELS),
  years_experience: z.number().min(0).max(60).nullable(),
  suggested_roles: z.array(text.min(1)).min(1).max(5).meta({ minItems: 3 }),
  skills: z.array(text).max(30),
  experience: z.array(role.extend({ highlights: z.array(text).max(2) })).max(8),
  education: z.array(education).max(4),
  projects: z.array(project).max(6),
});
export type ResumeProfile = z.infer<typeof ResumeProfileSchema>;

// What the user confirms, saved to profiles. Details left out are taken from their newest parsed resume.
export const ConfirmedProfileSchema = z.object({
  wanted_roles: z
    .array(text.min(1).max(100))
    .min(1)
    .max(5)
    .transform((roles) => [...new Set(roles)]),
  level: z.enum(LEVELS),
  education: z.array(education).nullish(),
  experience: z.array(role).nullish(),
  projects: z.array(project).nullish(),
});
export type ConfirmedProfile = z.infer<typeof ConfirmedProfileSchema>;
