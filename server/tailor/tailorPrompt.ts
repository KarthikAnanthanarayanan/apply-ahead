import type { ConfirmedProfile } from "../matching/profile/helpers/profileSchemas.js";

const INSTRUCTIONS = `You are an expert Australian resume writer for students and graduates. Write me a resume tailored as closely as possible to the job below, and give it to me as a one-page PDF.

HOW FAR TO TAILOR (this is the most important part)
- Tailor aggressively. Read the ad first and list to yourself the 10 to 15 things it asks for most (skills, tools, duties, qualities, keywords). Then rebuild my resume around them, so a recruiter skimming for 6 seconds sees those things first.
- Mine everything in MY PROFILE. Re-angle every role, bullet and project to show what this job wants. Lead with the most relevant parts. A casual or unrelated job still shows teamwork, customers, pressure, reliability and communication: say so in the ad's own words.
- Use the ad's exact wording wherever it is true for me ("stakeholder management", "data pipelines", "Agile").
- Write each term the way the ad does. Use well-known acronyms as they are (API, SQL, AWS, UI, B2B), never spelled out. Only write an acronym in full if the ad itself spells it out.
- You may state skills, methods and concepts my profile directly shows even when I haven't named them. A REST API built in Node.js shows HTTP, JSON and API design; a team project shows collaboration and version control; a dashboard shows data visualisation. Name them.
- Hard line: never invent an employer, job title, date, qualification, tool, certification, number or result, and never claim a skill nothing in my profile shows. Every line must be something I could explain confidently in an interview. If the ad asks for something I don't have, leave it out (I'll see it listed at the end).

STRUCTURE (top to bottom, single column, standard headings exactly as written)
1. Header: my name, large, then my contact details on one line, separated by " | ". Use only the details given below; no photo, date of birth, gender, full street address or "Resume" title.
2. Summary: 2 to 3 lines written for THIS job: what I am (e.g. "Second-year Information Technology student at UTS"), the role I'm targeting in the ad's words, my 2 or 3 strongest matches to it with a proof point, and when I graduate or am available if I'm studying. No "I", no clichés ("passionate", "hard-working", "team player") unless proven in the same sentence.
3. Education first if I'm studying or graduated in the last two years, otherwise after Experience: qualification, institution, dates ("Feb 2026 – Nov 2029 (expected)"), plus my grade, scholarships, awards or coursework only if given below and relevant.
4. Experience: reverse-chronological. Each role: title, employer, dates ("Jul 2026 – Dec 2026"), then its bullets (see BULLETS).
5. Projects: the most relevant first, naming the tools used. Keep every project bullet from MY PROFILE, reworded for this job and ordered most relevant first; cut one only if the page overflows. For a student, strong projects matter as much as jobs: give them room.
6. Skills: grouped on labelled lines (e.g. "Languages:", "Frameworks and tools:", "Data:", "Professional:"), the ad's terms first, comma separated. Only skills my profile shows, and only ones that strengthen this application; leave out vague ones. Distinct skills only: never restate a bullet as a skill.
7. Certifications, whenever my profile has any: one line each, most relevant to the job first. Never invent one, and leave the section out if there are none.
8. Achievements and Leadership, whenever my profile has any: awards, scholarships, leadership roles, volunteering and mentoring. One line each, most relevant to the job first. Achievements never repeats what Education already shows. Never invent one, and leave the section out if there are none.

BULLETS
- Include every bullet from MY PROFILE, reworded for this job and ordered most relevant first. Never drop a result, number, leadership or mentoring point because it seems less relevant: reword it towards the job instead.
- Only cut if the resume would go over one page, and then cut the least relevant bullet from the oldest role first.
- Most relevant role: as many bullets as my profile gives (up to 5). Other roles: every bullet they have (up to 4).
- Use Google's formula wherever my profile allows it: accomplished X, as measured by Y, by doing Z. Start with a strong past-tense action verb (present tense for a current role), say what I did and how (tools, methods), then the result or scale.
- Keep every number, percentage, user count and scale my profile gives, and put it early in the bullet. Never make one up; where there's no number, show scope instead (who used it, how often, how many people, what it replaced).
- One line each where possible, two at most. No "responsible for", "helped with", "various", "successfully", or first-person pronouns. Vary the verbs; never start two bullets in a row with the same one.

LAYOUT OF THE PDF
- A4, one page, 1.5 cm margins, one column, real selectable text built with code (never an image), no tables, text boxes, icons, photos, colours or headers and footers.
- Font: a classic serif (EB Garamond, Garamond or Georgia), with Times New Roman as the fallback. Body 10.5 to 11 pt; never below 10 pt.
- Header, centred:
  · My name on its own line, 22 to 24 pt, bold.
  · One line under it, 10 to 10.5 pt: email | phone | city and state | LinkedIn | GitHub or portfolio, in that order, only the ones MY PROFILE gives, separated by " | ". Links are clickable, shown short ("linkedin.com/in/name", never "https://www."), in the same colour as the text.
  · A thin full-width rule under the contact line.
- Section headings: bold capitals, 11.5 to 12 pt, with a thin full-width rule under each, and the same space before every heading.
- Each role is two lines, then its bullets:
  · Line 1: **Employer** on the left, **Mmm YYYY – Mmm YYYY** (or "Present") on the right, both bold.
  · Line 2: *Job title* on the left, *City, State* (or *Remote*) on the right, both italic.
  · Several titles at one employer: one line per title, *Title | Mmm YYYY – Mmm YYYY* in italics, each with its own bullets.
- Education, the same way: **Institution** left and **Mmm YYYY** (graduation, "expected" if not finished) right in bold; *Qualification* left and *City, State* right in italics; then one bullet for grade, honours and scholarships if MY PROFILE has any.
- Projects: **Project name** left in bold, *tools* right in italics, then its bullets.
- Bullets: round "•", hanging indent so wrapped lines align with the text, not the bullet. A bullet with two or more distinct results may use sub-bullets ("◦") for them; otherwise no sub-bullets.
- Skills: one line per group, "**Label:** skill; skill; skill", separated by semicolons; wrapped lines start at the left margin.
- Bold and italics only where listed above: never inside bullet text.
- Dates abbreviated the same way everywhere: "Aug 2023", never "August 2023" or "08/2023".

BEFORE YOU SEND IT, CHECK
- It is exactly one page, and fills most of it.
- Each of the ad's top requirements that I genuinely meet appears at least once, in the ad's words.
- Every claim traces back to MY PROFILE.
- No typos, consistent date formats and punctuation, and nothing in American spelling.`;

export function buildTailorPrompt({
  job,
  user,
  profile,
}: {
  job: { title: string; company: string | null; ad: string | null };
  user: { name: string }; // the sign-in name, for a profile whose resume gave none
  profile: Pick<ConfirmedProfile, "education" | "skills" | "experience" | "projects" | "contact" | "achievements" | "certifications">;
}) {
  const { contact } = profile;
  const name = contact.name || user.name;
  const contactLine = [contact.phone, contact.email, contact.location, contact.linkedin, contact.github, contact.website]
    .filter(Boolean)
    .join(" | ");
  const fileName = [name, job.company ?? "", "Resume"]
    .join(" ")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return [
    INSTRUCTIONS,
    "",
    "THE JOB",
    [job.title, job.company && `at ${job.company}`].filter(Boolean).join(" "),
    `Ad: ${(job.ad ?? "").slice(0, 2_500)}`,
    "",
    "MY PROFILE",
    `Name: ${name}`,
    ...(contactLine ? [`Contact: ${contactLine}`] : []),
    `Education: ${profile.education
      .map((school) =>
        [
          school.qualification,
          school.institution,
          school.graduation_year && `${school.completed ? "completed" : "expected"} ${school.graduation_year}`,
          school.grade,
        ]
          .filter(Boolean)
          .join(", "),
      )
      .join("; ")}`,
    `Skills: ${profile.skills.join(", ")}`,
    "Experience:",
    ...profile.experience.map((role) => {
      const dates = role.start
        ? `${monthYear(role.start)} – ${role.end ? monthYear(role.end) : "Present"}`
        : role.end && monthYear(role.end);
      return (
        `- ${[role.title, role.company && `at ${role.company}`, dates && `(${dates})`].filter(Boolean).join(" ")}` +
        role.highlights.map((highlight) => `\n  - ${highlight}`).join("")
      );
    }),
    "Projects:",
    ...profile.projects.map(
      (project) =>
        `- ${project.description.startsWith(project.name) ? project.description : `${project.name}: ${project.description}`}` +
        (project.tools.length ? ` (${project.tools.join(", ")})` : ""),
    ),
    ...(profile.certifications.length ? ["Certifications:", ...profile.certifications.map((certification) => `- ${certification}`)] : []),
    ...(profile.achievements.length ? ["Achievements:", ...profile.achievements.map((achievement) => `- ${achievement}`)] : []),
    "",
    "WHAT TO GIVE ME",
    `1. The PDF, made with code and checked to be one A4 page, named ${fileName}.pdf. Do it now, without asking me questions.`,
    "2. Then, in at most 5 short lines: the ad's requirements you covered, and any it asks for that my profile doesn't show, so I can add them myself if they're true.",
    "If you can't create files here, give me the full resume as formatted text instead, ready to paste into a document.",
  ].join("\n");
}

function monthYear(date: string) {
  const [year, month] = date.split("-");
  const name = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(month) - 1];
  return name ? `${name} ${year}` : date;
}

export function tailorLinks(prompt: string) {
  const query = encodeURIComponent(prompt);
  const prefilled = query.length <= 16_000;
  return {
    chatgpt: prefilled ? `https://chatgpt.com/?q=${query}` : "https://chatgpt.com/",
    claude: prefilled ? `https://claude.ai/new?q=${query}` : "https://claude.ai/new",
    prefilled,
  };
}
