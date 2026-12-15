import { z } from "zod";
import { LEVELS, type Level } from "../../shared/levels.js";

const text = z.string().trim();

// What gemini outputs after reading and destructuring a resume
export const ParsedResumeSchema = z.object({
  summary: z.string(),
  level: z.enum(LEVELS),
  years_experience: z.number().min(0).max(60).nullable(),
  suggested_roles: z.array(z.string().min(1)).min(1).max(5).meta({ minItems: 3, maxItems: 5 }),
  skills: list(text, 30),
  experience: list(
    z.object({
      title: text,
      company: text.nullable(),
      start: text.nullable(), // "YYYY-MM", or "YYYY" when the resume gives only the year
      end: text.nullable(), // null when it's the current role
      highlights: list(text, 2),
    }),
    8,
    (role) => role.title || role.highlights.length > 0,
  ),
  education: list(
    z.object({
      qualification: text,
      institution: text.nullable(),
      graduation_year: z.number().int().min(1950).max(2100).nullable(),
      completed: z.boolean(),
    }),
    4,
    (entry) => entry.qualification || entry.institution,
  ),
  projects: list(z.object({ name: text, description: text, tools: list(text) }), 6, (project) => project.name || project.description),
  candidate_name: z.string().nullable(),
});

// Gemini is told the most entries it may give, and the limit is checked again once empty entries are dropped.
function list<T extends z.ZodType>(entry: T, max?: number, saysSomething: (entry: z.output<T>) => unknown = Boolean) {
  return z
    .array(entry)
    .meta({ maxItems: max })
    .transform((entries) => entries.filter(saysSomething))
    .refine((entries) => !max || entries.length <= max);
}

export const ResumeProfileSchema = ParsedResumeSchema.omit({ candidate_name: true });
export type ResumeProfile = z.infer<typeof ResumeProfileSchema>;
export type Education = ResumeProfile["education"][number];

// Structure when user confirms
export const ConfirmedProfileSchema = z.object({
  wanted_roles: z
    .array(line(100).min(1))
    .min(1)
    .max(5)
    .transform((roles) => [...new Set(roles)]),
  level: z.enum(LEVELS),
  education: optionalList(
    z.object({
      qualification: line(200),
      institution: line(200).nullable(),
      graduation_year: z.number().int().min(1950).max(2100).nullable(),
      completed: z.boolean(),
    }),
    8,
  ),
  experience: optionalList(
    z.object({
      title: line(200),
      company: line(200).nullable(),
      start: line(40).nullable(),
      end: line(40).nullable(),
      highlights: z.array(line(500)).max(10),
    }),
    12,
  ),
  projects: optionalList(z.object({ name: line(200), description: line(1000), tools: z.array(line(100)).max(20) }), 10),
});
export type ConfirmedProfile = z.infer<typeof ConfirmedProfileSchema>;

// One line the user typed: control characters, line breaks and broken unicode become spaces, and it's trimmed.
function line(max: number) {
  return z
    .string()
    .overwrite((value) => value.replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]+/gu, " "))
    .trim()
    .max(max);
}

// A list the body may leave out (a stored profile has null until it's confirmed with one).
function optionalList<T extends z.ZodType>(entry: T, max: number) {
  return z
    .array(entry)
    .max(max)
    .nullish()
    .transform((value) => value ?? undefined)
    .optional();
}

// A confirmed profile as scoring reads it from profiles. Its education, experience and projects replace the resume
// parse's; null on a profile confirmed before it had them.
export interface ScoringProfile {
  wanted_roles: string[];
  role_summaries: (string | null)[]; // wanted_roles[i]'s summary, null while it isn't worked out
  level: Level;
  education: Education[] | null;
  experience: ResumeProfile["experience"] | null;
  projects: ResumeProfile["projects"] | null;
  profile_hash: string | null;
}
