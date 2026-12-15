import { databasePool } from "../../../../../../database/client.js";
import type { ConfirmedProfile } from "../../../profile/helpers/profileSchemas.js";
import { personGrade } from "../../../profile/helpers/personStageAndGrade.js";
import { embedContent } from "../shared/embedWithGemini.js";
import { toVector } from "../shared/embedInBatches.js";
import { GRADE_WORDS } from "../shared/summaryText.js";

const PROJECT_CHARS = 150; // of each project's description
// Contact details a resume line can carry: an email, a link, a phone number.
const CONTACT = /\S+@\S+\.\S+|https?:\/\/\S+|www\.\S+|(?:\+\d{1,3}|\b0)[\d ()-]{7,}\d/g;

// { level: "entry", education: [...], skills: ["TypeScript", "Go", ...], experience: [...], projects: [...] } -> [-0.0145, 0.0732, 0.0218, ...],
// saved as the profile's embedding.
export async function embedProfile(userId: string, profile: ConfirmedProfile): Promise<void> {
  const [vector] = await embedContent([queryText(profileText(profile))]);
  await databasePool().query("update profiles set profile_embedding = $2 where id = $1", [userId, toVector(vector!)]);
}

// RETRIEVAL_QUERY: a profile (profiles.profile_embedding), the query that finds the ads of the jobs it suits.
//   "task: search result | query: Level: entry ..."
function queryText(query: string): string {
  return `task: search result | query: ${query}`;
}

// What the profile's embedding is made from, compared with job ads. The summary and role highlights are left out
// (sentences about the person, which can name them), and so is anything that looks like contact details.
export function profileText(details: Omit<ConfirmedProfile, "wanted_roles">): string {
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

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const part = text.slice(0, max);
  const space = part.lastIndexOf(" ");
  return `${space > max * 0.6 ? part.slice(0, space) : part}…`;
}
