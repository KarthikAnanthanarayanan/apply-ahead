import type { ConfirmedProfile } from "../matching/profile/helpers/profileSchemas.js";

// Pure functions, no I/O: the Tailor resume prompt, the links that open it in ChatGPT or Claude, and the score estimate.

const MAX_AD_CHARS = 2_500;
const MAX_LINK_CHARS = 6_000; // an encoded prompt longer than this is too long for a link: it's copied to paste instead

export interface PromptJob {
  title: string;
  company: string | null;
  location: string | null; // "Sydney NSW"
  ad: string | null;
}

// The signed-in user's name and email, from their session: never stored.
export interface SessionUser {
  name: string;
  email: string;
}

export function buildTailorPrompt({ job, user, profile }: { job: PromptJob; user: SessionUser; profile: ConfirmedProfile }): string {
  const fileName = [user.name, job.company ?? ""]
    .join(" ")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return [
    "You are an expert Australian resume writer. Tailor my resume to the job below and give it to me as a PDF.",
    "",
    "RULES",
    "- Use ONLY facts from MY PROFILE. Never invent employers, dates, skills, tools, numbers or results.",
    "- One page, Australian English, ATS-friendly: plain headings (Summary, Experience, Projects, Education, Skills), no tables, columns, icons or photo.",
    "- Order my experience and projects by how relevant they are to this job.",
    "- 2 to 4 bullets per role, each starting with a strong verb, keeping every number my profile gives.",
    "- A two-sentence summary written for this job.",
    "",
    "THE JOB",
    [job.title, job.company && `at ${job.company}`, job.location && `(${job.location})`].filter(Boolean).join(" "),
    `Ad: ${(job.ad ?? "").slice(0, MAX_AD_CHARS)}`,
    "",
    "MY PROFILE",
    `Level: ${profile.level}`,
    `Education: ${profile.education
      .map((school) =>
        [
          school.qualification,
          school.institution,
          school.graduation_year && `${school.completed ? "" : "expected "}${school.graduation_year}`,
        ]
          .filter(Boolean)
          .join(", "),
      )
      .join("; ")}`,
    `Skills: ${profile.skills.join(", ")}`,
    "Experience:",
    ...profile.experience.map(
      (role) =>
        `- ${[role.title, role.company && `at ${role.company}`, roleDates(role) && `(${roleDates(role)})`].filter(Boolean).join(" ")}` +
        role.highlights.map((highlight) => `\n  - ${highlight}`).join(""),
    ),
    "Projects:",
    ...profile.projects.map(
      (project) =>
        `- ${project.description.startsWith(project.name) ? project.description : `${project.name}: ${project.description}`}` +
        (project.tools.length ? ` (${project.tools.join(", ")})` : ""),
    ),
    "",
    "OUTPUT",
    `- Create the resume as a PDF file I can download, named ${fileName ? `${fileName}-` : ""}resume.pdf.`,
    `- Put my name and contact details at the top: ${[user.name, user.email].filter(Boolean).join(", ")}.`,
    "- Do it now, without asking me questions.",
    "- If you cannot create files here, give me the full resume as text ready to paste into a document.",
  ].join("\n");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "Dec 2025 – Feb 2026", "Mar 2023 – Present", "2021"; null without a start or an end.
function roleDates({ start, end }: { start: string | null; end: string | null }): string | null {
  if (!start) return end && monthYear(end);
  return `${monthYear(start)} – ${end ? monthYear(end) : "Present"}`;
}

// "2025-12" -> "Dec 2025"; "2025" stays as it is.
function monthYear(date: string): string {
  const [year, month] = date.split("-");
  const name = MONTHS[Number(month) - 1];
  return month && name ? `${name} ${year}` : date;
}

// Links that open ChatGPT and Claude with the prompt typed in, or their plain pages when the prompt is too long for a
// link (prefilled false): the dialog copies the prompt for pasting there.
export function tailorLinks(prompt: string): { chatgpt: string; claude: string; prefilled: boolean } {
  const query = encodeURIComponent(prompt);
  const prefilled = query.length <= MAX_LINK_CHARS;
  return {
    chatgpt: prefilled ? `https://chatgpt.com/?q=${query}` : "https://chatgpt.com/",
    claude: prefilled ? `https://claude.ai/new?q=${query}` : "https://claude.ai/new",
    prefilled,
  };
}

// An ESTIMATE of the score after tailoring, not a score the match model gave. The job's asks are the profile's skills
// its ad names as whole words; the adds are the asks the most recent role doesn't name, which a tailored resume brings
// forward. The score rises by 15 times the share of asks that are adds (at least 1 when there are any), up to 99. Null
// when the job has no saved score or the ad names none of the skills.
export function tailoredScore(
  score: number | null,
  ad: string | null,
  profile: Pick<ConfirmedProfile, "skills" | "experience">,
): number | null {
  const asks = profile.skills.filter((skill) => skill && namesWord(ad ?? "", skill));
  if (score === null || asks.length === 0) return null;
  const latest = profile.experience.reduce<ConfirmedProfile["experience"][number] | null>(
    (latestSoFar, role) => (latestSoFar && recency(latestSoFar) >= recency(role) ? latestSoFar : role),
    null,
  );
  const latestText = latest ? [latest.title, ...latest.highlights].join("\n") : "";
  const adds = asks.filter((skill) => !namesWord(latestText, skill));
  const lift = adds.length ? Math.max(1, Math.round((15 * adds.length) / asks.length)) : 0;
  return Math.min(99, score + lift);
}

// Whether the text names the word whole: Java in "Java and SQL", not in "JavaScript"; C in "C and Go", not in "C++".
function namesWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_+#])${escaped}(?![\\p{L}\\p{N}_+#])`, "iu").test(text);
}

// A role's place in time, latest last: a current role (no end) is the latest; then by end, then by start.
const recency = (role: { start: string | null; end: string | null }) => `${role.end ?? "9999"}|${role.start ?? ""}`;
