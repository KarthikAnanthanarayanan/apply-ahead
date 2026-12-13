// A job title as employers type it, tidied once as the job is fetched: without the shouting, stars, exclamation marks
// and calls to action that sell the ad ("**URGENT START**", "APPLY NOW!!", "Hiring now"), and in title case when it's
// all capitals. Words that name the job stay, even ones that look like noise elsewhere ("Urgent Care Nurse", "New
// Business Manager"): only a tag is removed.

const CALLS_TO_ACTION = [
  /\bapply (now|today)\b/gi,
  /\b(now hiring|hiring now|we'?re hiring)( for \d{4})?\b/gi,
  /\b(immediate(ly)?|asap) start\b|\bstart (immediately|asap|now)\b/gi,
  /\burgent(ly)?\s+(start|hire|hiring|requirement|required|need(ed)?|vacancy|role|position|opening)\b/gi,
  /\b(URGENT(LY)?|NEW)\b(?=\s*[!:\-–|*\])]|\s*$)/g, // a capitalised tag: "URGENT!", "NEW:", "- URGENT"
  /^\s*(urgent(ly)?|new)\s*[!:\-–|]+/gi, // "Urgent: ...", "New - ..."
  /[([]\s*(urgent|new|hot|immediate start)\s*[)\]]/gi, // "(Urgent)", "[NEW]"
];
// Exclamation marks go where they end the title or a part of it; one inside a sentence ("Explore! Chefs wanted") stays.
const DECORATION = /\*+|!+(?=\s*([-–—|:)\]]|$))|[★☆✨🔥⭐️💥🚨📣👉✅💰💸🌟]+/gu;
const DANGLING = /^[\s\-–—|:,/]+|[\s\-–—|:,/]+$/g;

// Short words that are words, not acronyms, when a shouted title is put in title case.
const SHORT_WORDS = new Set(
  "mid day top key new old art law car bus sea air gas oil pay job all one two own dog cat pet spa gym bar fit tax aid net web end box van cab zoo toy ice pub hub".split(
    " ",
  ),
);
const MINOR = new Set(["and", "of", "for", "the", "in", "at", "to", "a", "an", "on", "or", "with", "by", "from"]);

export function tidyTitle(title: string): string {
  let tidy = title;
  for (const pattern of CALLS_TO_ACTION) tidy = tidy.replace(pattern, " ");
  tidy = tidy.replace(DECORATION, " ").replace(/\(\s*\)|\[\s*\]/g, " ");
  tidy = tidy
    .replace(/\s{2,}/g, " ")
    .replace(DANGLING, "")
    .trim();
  // A separator left between two removed tags: "Driver - - Sydney".
  tidy = tidy.replace(/(\s[-–—|])(\s[-–—|])+\s/g, "$1 ");
  // All capitals, with at least one word long enough to be a word rather than an acronym ("CRA II/ SCRA" isn't shouting),
  // goes in title case, keeping short capitalised words that aren't ordinary words as the acronyms they are ("AM", "PTE",
  // "HR").
  const letters = tidy.replace(/[^\p{L}]/gu, "");
  if (letters === letters.toUpperCase() && letters !== letters.toLowerCase() && /\p{L}{5,}/u.test(tidy)) {
    let first = true;
    tidy = tidy.replace(/\p{L}[\p{L}']*/gu, (word) => {
      const lower = word.toLowerCase();
      const isFirst = first;
      first = false;
      if (word.length <= 3 && !SHORT_WORDS.has(lower) && !MINOR.has(lower)) return word;
      if (!isFirst && MINOR.has(lower)) return lower;
      return lower[0]!.toUpperCase() + lower.slice(1);
    });
  }
  return tidy || title.trim();
}

// A normalised title without its stage and seniority words: "graduate software engineer" and "senior software
// engineer" are both "software engineer". Titles are compared with roles on this, so a role matches a job of any level;
// the level is judged apart, from the title's words and the ad (jobFacts). A title of nothing but such words ("graduate
// program", "team leader") is kept whole. What the words leave behind goes too: a joining word they started
// ("intermediate and senior developers" is "developers") and an alternative they made the same as the one before it
// ("finance manager/senior finance manager" is "finance manager").

const STAGE_PHRASE =
  /\b(graduate|grad|internship|intern|vacation|summer|cadet|cadetship|trainee|traineeship|apprentice|apprenticeship|early careers?|school leavers?)\s+(program(me)?s?|schemes?|intakes?|roles?|positions?|opportunit(y|ies)|students?|placements?)\b/g;

const WORDS = [
  "new grad",
  "graduates?",
  "grads?",
  "early careers?",
  "school leavers?",
  "school[- ]based",
  "entry[- ]level",
  "junior",
  "jnr",
  "jr",
  "interns?",
  "internships?",
  "vacationers?",
  "trainees?",
  "traineeships?",
  "apprentices?",
  "apprenticeships?",
  "cadets?",
  "cadetships?",
  "mid[- ]level",
  "intermediate",
  "experienced",
  "senior",
  "snr",
  "sr",
  "leading hand",
  "team lead(er)?",
  "lead(?![ -](generation|gen|qualification))",
  "principal",
  "head of",
  "(level|grade|band) ?\\d+",
  "i|ii|iii|iv",
  "20[2-3]\\d(/\\d{2,4})?",
];

const STAGE_WORDS = new RegExp(`(?<![\\w-])(${WORDS.join("|")})(?![\\w-])`, "g");
const EMPTY_BRACKETS = /\(\s*\)|\[\s*\]/g;
const SEPARATOR = /\s*([-–—|/,:&+])\s*(?=[-–—|/,:&+]|$)|^\s*[-–—|/,:&+]\s*|^(and|or) /g;
const SAME_ALTERNATIVE = /\b([a-z][\w&' ]*?)\s*\/\s*\1\b/g;

export function baseTitle(normalised: string): string {
  const stripped = normalised.replace(STAGE_PHRASE, " ").replace(STAGE_WORDS, " ").replace(EMPTY_BRACKETS, " ").replace(/\s+/g, " ").trim();
  let tidy = stripped;
  for (let before = ""; before !== tidy; ) {
    before = tidy;
    tidy = tidy.replace(SEPARATOR, " ").replace(SAME_ALTERNATIVE, "$1").replace(/\s+/g, " ").trim();
  }
  return /[a-z]/.test(tidy) ? tidy : normalised;
}
