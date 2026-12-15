import { createHash } from "node:crypto";
import { z } from "zod";
import { queryText } from "../ai/embedAndSave.js";
import { EducationSchema, LEVELS, readLevel, type ResumeProfile } from "../resumes/profile.js";
import { personGrade } from "../resumes/personStageAndGrade.js";
import { GRADE_WORDS } from "./summaryText.js";

// A saved profile as scoring reads it. Its confirmed education, experience and projects replace the resume parse's;
// null on a profile saved before it had them.
const orNull = <T extends z.ZodType>(schema: T) => schema.nullish().transform((value) => value ?? null);
export const ScoringProfileSchema = z.object({
  wanted_roles: z.array(z.string()).min(1), // the user's roles, in their order
  role_summaries: z.array(z.string().nullable()).default([]), // each role's summary, null while it isn't worked out
  level: z.preprocess(readLevel, z.enum(LEVELS)),
  education: orNull(z.array(EducationSchema)),
  experience: orNull(
    z.array(
      z.object({
        title: z.string(),
        company: z.string().nullable(),
        start: z.string().nullable(),
        end: z.string().nullable(),
        highlights: z.array(z.string()),
      }),
    ),
  ),
  projects: orNull(z.array(z.object({ name: z.string(), description: z.string(), tools: z.array(z.string()) }))),
  profile_hash: orNull(z.string()),
});
export type ScoringProfile = z.infer<typeof ScoringProfileSchema>;

type ProfileDetails = Pick<ResumeProfile, "level" | "years_experience" | "skills" | "experience" | "education" | "projects">;

// The profile's confirmed details with the resume parse's years and skills, which only a resume has.
export function profileDetails(
  profile: Pick<ScoringProfile, "level"> & Partial<Pick<ScoringProfile, "education" | "experience" | "projects">>,
  parsedResume: ResumeProfile | null,
): ProfileDetails {
  return {
    level: profile.level,
    years_experience: parsedResume?.years_experience ?? null,
    skills: parsedResume?.skills ?? [],
    experience: profile.experience ?? parsedResume?.experience ?? [],
    education: profile.education ?? parsedResume?.education ?? [],
    projects: profile.projects ?? parsedResume?.projects ?? [],
  };
}

const PROJECT_CHARS = 150; // of each project's description
// Contact details a resume line can carry: an email, a link, a phone number.
const CONTACT = /\S+@\S+\.\S+|https?:\/\/\S+|www\.\S+|(?:\+\d{1,3}|\b0)[\d ()-]{7,}\d/g;

// What the profile's embedding is made from, compared with job ads. The summary and role highlights are left out
// (sentences about the person, which can name them), and so is anything that looks like contact details.
export function profileText(details: ProfileDetails): string {
  const roles = details.experience.map((role) => (role.company ? `${role.title} at ${role.company}` : role.title));
  // "Bachelor of Nursing, Deakin University (2025)", or "(expected 2027)" while studying.
  const education = details.education.map((entry) => {
    const named = [entry.qualification, entry.institution].filter(Boolean).join(", ");
    return entry.graduation_year === null ? named : `${named} (${entry.completed ? "" : "expected "}${entry.graduation_year})`;
  });
  const projects = details.projects.map(
    (project) =>
      [project.name, cut(project.description, PROJECT_CHARS)].filter(Boolean).join(": ") +
      (project.tools.length > 0 ? ` (${project.tools.join(", ")})` : ""),
  );
  return [
    `Level: ${GRADE_WORDS[personGrade(details.level, details.years_experience)]}`,
    education.length > 0 ? `Education: ${education.join("; ")}` : "",
    details.skills.length > 0 ? `Skills: ${details.skills.join(", ")}` : "",
    roles.length > 0 ? `Experience: ${roles.join("; ")}` : "",
    projects.length > 0 ? `Projects: ${projects.join("; ")}` : "",
  ]
    .filter(Boolean)
    .map((line) => line.replace(CONTACT, "").replace(/\s+/g, " ").trim())
    .join("\n");
}

// profiles.profile_hash: of the text as embedded, task prefix included, so a profile embedded for another task is
// embedded again.
export function profileHash(text: string): string {
  return createHash("sha256").update(queryText(text)).digest("hex");
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const part = text.slice(0, max);
  const space = part.lastIndexOf(" ");
  return `${space > max * 0.6 ? part.slice(0, space) : part}…`;
}
