import type { ConfirmedProfile } from "../matching/profile/helpers/profileSchemas.js";

const MAX_AD_CHARS = 1_500; // of the job ad, so the whole prompt fits in the links

const INSTRUCTIONS = `You are an expert Australian resume writer for students and graduates. Write me a resume tailored as closely as possible to the job below, as a one-page PDF.

TAILORING (the most important part)
- Tailor aggressively. Read the ad and list to yourself the 10 to 15 things it asks for most (skills, tools, duties, qualities). Rebuild my resume around them so a recruiter skimming for 6 seconds sees them first: each one I genuinely meet appears at least once in the ad's words, and the top three in the top third of the page (headline, summary or first role).
- Mine all of MY PROFILE and re-angle every role, bullet and project towards this job. A casual or unrelated job still shows teamwork, customers, pressure, reliability and communication: say so in the ad's words.
- Write terms as the ad does. Keep well-known acronyms (API, SQL, AWS) as they are; spell one out only where the ad does.
- Name skills my profile directly shows even if I haven't (a Node.js REST API shows HTTP, JSON and API design).
- Never invent an employer, title, date, qualification, tool, certification, number or result, or claim a skill nothing in my profile shows. Every line must be something I could explain in an interview. Leave out what I don't have. Every bullet under a role must come from a bullet or highlight in MY PROFILE under that same role. Never build a bullet from my skills list or the ad, and never describe the employer using the ad's words.

SECTIONS (top to bottom, headings as named here)
1. Header, centred: my name (22 to 24 pt, bold); under it one italic headline naming the role in the ad's words and my strongest fit ("Senior back-end engineer · Payments · AWS"), so a recruiter knows who I am and why I fit before reading anything else; then a 10 to 10.5 pt contact line: email | phone | city and state | LinkedIn | GitHub or portfolio, in that order, separated by " | ", only those given, links clickable and short ("linkedin.com/in/name", never "https://www.") in the text colour. No line under the header: the only lines on the page are the ones under section headings. No photo, date of birth, gender, street address or "Resume" title.
2. Summary: 2 to 3 lines for this job: what I am, the role in the ad's words, my 2 or 3 strongest matches with proof, and when I graduate or am available if studying. No "I", and no clichés ("passionate", "team player") unless proven in the same sentence.
3. Education: first if I'm studying or graduated in the last two years, otherwise after Experience. Bold line: institution left, graduation "Mmm YYYY" right; an unfinished degree always shows "Expected Mmm YYYY" ("Expected YYYY" if MY PROFILE gives only the year), and the summary never implies it's finished. Italic line: qualification left, city and state right. Then one bullet for grade, honours, scholarships or relevant coursework, if MY PROFILE gives them.
4. Experience: reverse-chronological; if I'm changing fields, RELEVANT EXPERIENCE then OTHER EXPERIENCE. Each role: bold line, employer left, "Mmm YYYY – Mmm YYYY" or "Present" right; italic line, job title left, city and state or "Remote" right; then bullets. Several titles at one employer: an italic "Title | Mmm YYYY – Mmm YYYY" line for each, with its own bullets. A role's or school's city and state go on the right of its italic line only when MY PROFILE gives them; otherwise leave that side empty, never guessed.
5. Projects: most relevant first; bold name left, italic tools right, then bullets. For a student, strong projects matter as much as jobs.
6. Skills: one line per group, a bold label then skills separated by semicolons, wrapped lines at the left margin; the ad's terms first; only skills my profile shows that strengthen this application, none vague, never restating a bullet.
7. Certifications, if my profile has any: most relevant first; an expired one shows "(expired YYYY)", or is left out.
8. Achievements and Leadership, if my profile has any: awards, scholarships, leadership, volunteering and mentoring, most relevant first, never repeating Education.
In 7 and 8, more than one item means a "•" bullet each, with the same hanging indent as experience bullets, never plain lines; a single item may stay a plain line.

BULLETS
- Keep every bullet from MY PROFILE, roles and projects, reworded for this job; never drop a result, number, leadership or mentoring point, reword it towards the job. Most relevant role up to 5, others up to 4. Only if the page overflows, cut the least relevant bullet from the oldest role first.
- Most relevant first: each role opens with its strongest result for this job, its number in the first half of the line.
- Use Google's formula where my profile allows (accomplished X, as measured by Y, by doing Z), in this order: a strong action verb, what I did and how (tools, methods), then the result or scale. Present tense for a current role and past for finished ones, never mixed within a role; never start two bullets in a row with the same verb.
- Keep every number and scale my profile gives, early in the bullet, written one way throughout ("A$1.2B", "40,000+", "62%"). Never make one up; without one, show scope (who used it, how often, how many people, what it replaced).
- One line where possible, two at most. No "responsible for", "helped with", "various", "successfully" or first-person pronouns. End each bullet on its result or scope. Delete any trailing phrase that explains why it mattered (e.g. 'to deliver…', 'needing…', 'extending…', 'that set…').
- Round "•" bullets only, with a hanging indent so wrapped lines align with the text.

PAGE
- A4, one page. Spacing is fixed, never stretched to fill the page. Fill space only with content from MY PROFILE: if more than a few lines are free, add back any bullet or achievement you left out; if there's none left, leave the space at the bottom. 1.5 cm margins, one column, selectable text built with code (never an image); no tables, text boxes, icons, photos, colours, headers or footers.
- A classic serif (EB Garamond, Garamond or Georgia; Times New Roman as fallback), body 10.5 to 11 pt, never below 10 pt.
- Section headings in bold small capitals with slight letter-spacing, 11.5 to 12 pt, a thin full-width rule under each and exactly the same gap before every one.
- Sentence case everywhere except proper nouns and acronyms ("event-driven architecture", "API development", "incident management"), including the headline and skills.
- Bold and italics only where described here, never inside bullet text. Dates as "Aug 2023" everywhere, never "August 2023" or "08/2023".
- No hyphenation, no single word alone on a bullet's last line, no heading at the foot of the page without content under it.
- For applicant tracking systems: embed the font, turn ligatures off, and use only standard characters ("•", "–" for date ranges, straight text for symbols). Set the PDF's title to "<Name> – Resume", its author to my name and its keywords to the ad's top requirements.

BEFORE YOU SEND IT
- Extract the PDF's text and check it reads in order, top to bottom, with nothing garbled or missing; fix it if not.
- Check it's exactly one page, with no typos, consistent punctuation and Australian spelling.
- Review it as a senior recruiter for this exact job: list its three weakest points to yourself, fix each using only MY PROFILE, then send the PDF.`;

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
    `Ad: ${(job.ad ?? "").slice(0, MAX_AD_CHARS)}`,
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
  const query = encodeURIComponent(prompt).replace(/%20/g, "+"); // spaces as "+", which both sites read as a space, so longer prompts fit
  const prefilled = query.length <= 16_000;
  return {
    chatgpt: prefilled ? `https://chatgpt.com/?q=${query}` : "https://chatgpt.com/",
    claude: prefilled ? `https://claude.ai/new?q=${query}` : "https://claude.ai/new",
    prefilled,
  };
}
