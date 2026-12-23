import { z } from "zod";

// Entry covers students, interns, graduates and juniors; senior covers leads, managers and executives.
export const LEVELS = ["entry", "mid", "senior"] as const;
export type Level = (typeof LEVELS)[number];

// A list cut to its first max entries rather than refused; maxItems tells Gemini the limit.
const upTo = <T extends z.ZodType>(entry: T, max: number) =>
  z
    .array(entry)
    .meta({ maxItems: max })
    .transform((items) => items.slice(0, max));

// Trimmed, on one line: control characters, line breaks and broken unicode become spaces.
const text = z
  .string()
  .overwrite((value) => value.slice(0, 5_000).replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]+/gu, " "))
  .trim();

// Text a resume may not give: null when it doesn't, missing in a profile saved before the field.
const optionalText = text.nullish();

const education = z.object({
  qualification: text,
  institution: text.nullable(),
  graduation_year: z.int().min(1950).max(2100).nullable().catch(null),
  graduation_month: z.int().min(1).max(12).nullish().catch(null), // 1-12 with graduation_year; null when the resume gives none, missing on older profiles
  completed: z.boolean(), // false while they're still studying, when graduation_year is the year they expect to finish
  grade: optionalText, // as the resume writes it: "WAM 95.40", "GPA 6.5/7", "Distinction average"
});
// location is a city and state ("Sydney NSW"), never a street address.
const contact = z.object({
  name: optionalText,
  phone: optionalText,
  email: optionalText,
  location: optionalText,
  linkedin: optionalText,
  github: optionalText,
  website: optionalText,
});
const role = z.object({
  title: text,
  company: text.nullable(),
  start: text.nullable(), // "YYYY-MM", or "YYYY" when the resume gives only the year
  end: text.nullable(), // null when it's the current role
  highlights: z.array(text),
});
const project = z.object({ name: text, description: text, tools: z.array(text) });

const years = z
  .number()
  .nullable()
  .transform((value) => (value === null ? null : Math.min(Math.max(value, 0), 60)))
  .meta({ minimum: 0, maximum: 60 });

// Gemini's reading of a resume, as it's asked for it (with the most entries of each list) and saved to resumes.gemini_profile.
export const ResumeProfileSchema = z.object({
  level: z.enum(LEVELS),
  years_experience: years,
  suggested_roles: upTo(text, 5)
    .transform((roles) => roles.filter(Boolean))
    .meta({ minItems: 3 }),
  skills: upTo(text, 30),
  experience: upTo(role.extend({ highlights: upTo(text, 6) }), 8),
  education: upTo(education, 4),
  projects: upTo(project, 6),
  contact,
  achievements: upTo(text, 12),
  certifications: upTo(text, 8),
});
export type ResumeProfile = z.infer<typeof ResumeProfileSchema>;

// What the user confirms, saved to profiles.
export const ConfirmedProfileSchema = z.object({
  wanted_roles: upTo(text.transform((value) => value.slice(0, 100)).pipe(text), 5)
    .transform((roles) => [...new Set(roles.filter(Boolean))])
    .check(z.minLength(1)),
  level: z.enum(LEVELS),
  years_experience: years.default(null),
  skills: upTo(text, 30).default([]),
  education: upTo(education, 20).default([]),
  experience: upTo(role.extend({ highlights: upTo(text, 40) }), 40).default([]),
  projects: upTo(project.extend({ tools: upTo(text, 40) }), 40).default([]),
  contact: contact.default({}),
  achievements: upTo(text, 12).default([]),
  certifications: upTo(text, 8).default([]),
});
export type ConfirmedProfile = z.infer<typeof ConfirmedProfileSchema>;
