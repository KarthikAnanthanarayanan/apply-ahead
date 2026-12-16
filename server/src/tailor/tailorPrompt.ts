import type { ConfirmedProfile } from "../matching/profile/helpers/profileSchemas.js";

// Pure functions, no I/O: the Tailor resume prompt, the links that open it in ChatGPT or Claude, and the score estimate.

const MAX_AD_CHARS = 2_500;
const MAX_LINK_CHARS = 16_000; // an encoded prompt longer than this is too long for a link: it's copied to paste instead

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

// The instructions every tailored resume follows, whatever the job. Written for ChatGPT and Claude, which both read this
// as the start of a new chat and can make a PDF with code. Based on what Australian graduate recruiters ask for: one
// page for students and graduates, reverse-chronological, keyword-matched to the ad, ATS-safe (one column, standard
// headings, real text), bullets written as accomplished X as measured by Y by doing Z, and no photo, date of birth or
// full address.
const INSTRUCTIONS = `You are an expert Australian resume writer for students and graduates. Write me a resume tailored as closely as possible to the job below, and give it to me as a one-page PDF.

HOW FAR TO TAILOR (this is the most important part)
- Tailor aggressively. Read the ad first and list to yourself the 10 to 15 things it asks for most (skills, tools, duties, qualities, keywords). Then rebuild my resume around them, so a recruiter skimming for 6 seconds sees those things first.
- Mine everything in MY PROFILE. Re-angle every role, bullet and project to show what this job wants. Lead with the most relevant parts. A casual or unrelated job still shows teamwork, customers, pressure, reliability and communication: say so in the ad's own words.
- Use the ad's exact wording wherever it is true for me ("stakeholder management", "data pipelines", "Agile"), and write each key term once in full with its acronym, e.g. "Amazon Web Services (AWS)", so both human and ATS searches find it.
- You may state skills, methods and concepts my profile directly shows even when I haven't named them. A REST API built in Node.js shows HTTP, JSON and API design; a team project shows collaboration and version control; a dashboard shows data visualisation. Name them.
- Hard line: never invent an employer, job title, date, qualification, tool, certification, number or result, and never claim a skill nothing in my profile shows. Every line must be something I could explain confidently in an interview. If the ad asks for something I don't have, leave it out (I'll see it listed at the end).

STRUCTURE (top to bottom, single column, standard headings exactly as written)
1. Header: my name, large, then my contact details on one line, separated by " | ". Use only the details given below; no photo, date of birth, gender, full street address or "Resume" title.
2. Summary: 2 to 3 lines written for THIS job: what I am (e.g. "Second-year Information Technology student at UTS"), the role I'm targeting in the ad's words, my 2 or 3 strongest matches to it with a proof point, and when I graduate or am available if I'm studying. No "I", no clichés ("passionate", "hard-working", "team player") unless proven in the same sentence.
3. Education first if I'm studying or graduated in the last two years, otherwise after Experience: qualification, institution, dates ("Feb 2026 – Nov 2029 (expected)"), plus WAM/GPA, scholarships, awards or coursework only if given below and relevant.
4. Experience: reverse-chronological. Each role: title, employer, location if known, dates ("Jul 2026 – Dec 2026"), then 2 to 4 bullets, most relevant first. Give the most relevant role the most bullets.
5. Projects: the most relevant first, 1 to 3 bullets each, naming the tools used. For a student, strong projects matter as much as jobs: give them room.
6. Skills: grouped on labelled lines (e.g. "Languages:", "Frameworks and tools:", "Data:", "Professional:"), the ad's terms first, comma separated. Only skills my profile shows.

BULLETS
- Use Google's formula wherever my profile allows it: accomplished X, as measured by Y, by doing Z. Start with a strong past-tense action verb (present tense for a current role), say what I did and how (tools, methods), then the result or scale.
- Keep every number, percentage, user count and scale my profile gives, and put it early in the bullet. Never make one up; where there's no number, show scope instead (who used it, how often, how many people, what it replaced).
- One line each where possible, two at most. No "responsible for", "helped with", "various", "successfully", or first-person pronouns. Vary the verbs; never start two bullets in a row with the same one.

LAYOUT OF THE PDF
- A4 portrait, one page, filled: aim for 90 to 100% of the page with no overflow. If it's short, add more true, relevant bullets, project detail or skills; if it's long, cut the least relevant bullets first. Never go below 10 pt body text or 1.5 cm margins to make it fit.
- Clean and modern but ATS-safe: one column, left-aligned, real selectable text (build it with code, never as an image), no tables, text boxes, columns, icons, graphics, colour blocks, or headers and footers. Name 20 to 22 pt bold; section headings 11 to 12 pt bold in capitals with a thin rule under them; body 10.5 to 11 pt in a standard font (Calibri, Arial or Helvetica); simple round bullets; dates right-aligned on the same line as each role.
- Australian English throughout (organised, analyse, programme for events, program for software).

BEFORE YOU SEND IT, CHECK
- It is exactly one page, and fills most of it.
- Each of the ad's top requirements that I genuinely meet appears at least once, in the ad's words.
- Every claim traces back to MY PROFILE.
- No typos, consistent date formats and punctuation, and nothing in American spelling.`;

// The prompt "Tailor resume" opens ChatGPT or Claude with: the fixed instructions, then this job, this user and their
// confirmed profile, then what to hand back.
export function buildTailorPrompt({ job, user, profile }: { job: PromptJob; user: SessionUser; profile: ConfirmedProfile }): string {
  const fileName = [user.name, job.company ?? "", "Resume"]
    .join(" ")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return [
    INSTRUCTIONS,
    "",
    "THE JOB",
    [job.title, job.company && `at ${job.company}`, job.location && `(${job.location})`].filter(Boolean).join(" "),
    `Ad: ${(job.ad ?? "").slice(0, MAX_AD_CHARS)}`,
    "",
    "MY PROFILE",
    `Name: ${user.name}`,
    `Contact: ${user.email}`,
    `Level: ${profile.level}`,
    `Education: ${profile.education
      .map((school) =>
        [
          school.qualification,
          school.institution,
          school.graduation_year && `${school.completed ? "completed" : "expected"} ${school.graduation_year}`,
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
    "WHAT TO GIVE ME",
    `1. The PDF, made with code and checked to be one A4 page, named ${fileName}.pdf. Do it now, without asking me questions.`,
    "2. Then, in at most 5 short lines: the ad's requirements you covered, and any it asks for that my profile doesn't show, so I can add them myself if they're true.",
    "If you can't create files here, give me the full resume as formatted text instead, ready to paste into a document.",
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
