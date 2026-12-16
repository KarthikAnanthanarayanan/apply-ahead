import { databasePool } from "../../../../../../database/client.js";
import type { ConfirmedProfile } from "../../../profile/helpers/profileSchemas.js";
import { personGrade } from "../../../profile/helpers/personStageAndGrade.js";
import { embedContent } from "../shared/embedWithGemini.js";
import { toVector } from "../shared/embedInBatches.js";
import { GRADE_WORDS } from "../shared/summaryText.js";

// Embedding the whole profile
//   Level: entry
//   Education: Bachelor of Information Technology, University of Technology Sydney (expected 2029)
//   Skills: TypeScript, Go, PostgreSQL, React, ...
//   Experience: Software Engineer Intern at UpGuard; Data Analyst Intern at UNSW
//   Projects: ApplySmart: job matching for Australian students... (TypeScript, PostgreSQL, Gemini)

const PROJECT_CHARS = 150; // MAX for each project description

// { level: "entry", education: [...], skills: ["TypeScript", "Go", ...], experience: [...], projects: [...] } -> [-0.0145, 0.0732, 0.0218, ...],
export async function embedProfile(userId: string, profile: ConfirmedProfile): Promise<void> {
  const [vector] = await embedContent([`task: search result | query: ${profileText(profile)}`]); // take first vector which is the only one
  await databasePool().query("update profiles set profile_embedding = $2 where id = $1", [userId, toVector(vector!)]);
}

// Converts the profile to a nice data structure for gemini
export function profileText({ level, years_experience, education, skills, experience, projects }: ConfirmedProfile): string {
  return [
    `Level: ${GRADE_WORDS[personGrade(level, years_experience)]}`,
    // "Bachelor of Nursing, Deakin University (2025)", or "(expected 2027)" while studying.
    education.length > 0 &&
      `Education: ${education
        .map(
          (entry) =>
            [entry.qualification, entry.institution].filter(Boolean).join(", ") +
            (entry.graduation_year === null ? "" : ` (${entry.completed ? "" : "expected "}${entry.graduation_year})`),
        )
        .join("; ")}`,
    skills.length > 0 && `Skills: ${skills.join(", ")}`,
    experience.length > 0 &&
      `Experience: ${experience.map((role) => (role.company ? `${role.title} at ${role.company}` : role.title)).join("; ")}`,
    projects.length > 0 &&
      `Projects: ${projects
        .map(
          (project) =>
            [project.name, project.description.slice(0, PROJECT_CHARS)].filter(Boolean).join(": ") +
            (project.tools.length > 0 ? ` (${project.tools.join(", ")})` : ""),
        )
        .join("; ")}`,
  ]
    .filter(Boolean)
    .join("\n");
}
