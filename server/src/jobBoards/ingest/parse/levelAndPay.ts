// Reads a job's level (entry, mid, senior), stage (internship, graduate), leads and pay from its title and ad, and a
// title without its level words (baseTitle).
import type { Level } from "../../../resumes/profile.js";

type Stage = "internship" | "graduate";
type Seniority = (typeof SENIORITIES)[number];

export interface JobFacts {
  level?: Level;
  stage?: Stage;
  leads?: "lead" | "exec"; // a senior title over people: a team (lead) or a whole area (exec)
  pay?: string; // as the ad writes it: "$90,000 - $110,000 + super", "$45/hr"
}

// Least to most senior.
const SENIORITIES = ["intern", "graduate", "entry", "mid", "senior", "lead", "exec"] as const;
const SENIORITY_LEVEL: Record<Seniority, Level> = {
  intern: "entry",
  graduate: "entry",
  entry: "entry",
  mid: "mid",
  senior: "senior",
  lead: "senior",
  exec: "senior",
};
const SENIORITY_STAGE: Partial<Record<Seniority, Stage>> = { intern: "internship", graduate: "graduate" };
// The job types (workModeJobTypeAndDate.ts) that give a stage when the title doesn't.
const TYPE_STAGE: Record<string, Stage> = { internship: "internship", cadetship: "internship", graduate: "graduate" };

// The title's seniority, unless the ad asks for a lower one: "Senior Engineer" asking for 1 year is entry. A manager
// title with no level of its own takes the ad's, else mid.
export function jobFacts(title: string, description: string, employmentType: string | null = null): JobFacts {
  const inAd = experienceSeniority(description);
  const inTitle = titleSeniority(title);
  let seniority: Seniority | undefined;
  if (inTitle) {
    const adIsLower = inAd && inAd !== "senior" && SENIORITIES.indexOf(inAd) < SENIORITIES.indexOf(inTitle);
    seniority = adIsLower ? inAd : inTitle;
  } else seniority = MANAGER.test(title) ? (inAd ?? "mid") : inAd;
  const stage = (seniority && SENIORITY_STAGE[seniority]) ?? (employmentType ? TYPE_STAGE[employmentType] : undefined);
  const facts: JobFacts = {};
  const level = seniority ? SENIORITY_LEVEL[seniority] : stage ? "entry" : undefined;
  if (level) facts.level = level;
  if (stage) facts.stage = stage;
  if (seniority === "lead" || seniority === "exec") facts.leads = seniority;
  const pay = readPay(description);
  if (pay) facts.pay = pay;
  return facts;
}

const MANAGER = /\bmanager\b/i;

// The most years of experience the ad asks for, a line at a time: 5+ is senior, 2+ mid, less entry. "No experience
// required" is entry. undefined when it names no years.
function experienceSeniority(description: string): Seniority | undefined {
  let most: number | null = null;
  for (const line of description.split("\n")) {
    if (NO_EXPERIENCE.test(line)) return "entry";
    const match = YEARS_EXPERIENCE.exec(line);
    const years = match ? (NUMBER_WORDS[match[1]!.toLowerCase()] ?? Number(match[1])) : null;
    if (years !== null && years <= 20) most = Math.max(most ?? 0, years);
  }
  if (most === null) return undefined;
  return most >= 5 ? "senior" : most >= 2 ? "mid" : "entry";
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const COUNT = "\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten";
// "3+ years of experience", "5-7 yrs commercial experience", "2 years' post-registration"
const YEARS_EXPERIENCE = new RegExp(
  `\\b(${COUNT})\\s*\\+?\\s*(?:(?:-|–|to)\\s*(?:${COUNT})\\s*\\+?\\s*)?(?:\\(\\d+\\)\\s*)?(?:years?|yrs?)['’]?\\s*(?:of\\s+)?(?:[\\w&/'’-]+\\s+){0,5}?(?:experience|exp\\b|practice|post[- ](?:qualification|registration|trade|apprenticeship|graduate|grad|admission))`,
  "i",
);
const NO_EXPERIENCE = /\bno (?:prior |previous )?experience (?:is )?(?:necessary|required|needed)\b/i;

// The first TITLE_LEVELS pattern the title matches; null when it names no level.
export function titleSeniority(title: string): Seniority | null {
  for (const [pattern, seniority] of TITLE_LEVELS) if (pattern.test(title)) return seniority;
  return null;
}

// In order; null: a title that names no level ("Assistant Manager", "Executive Assistant").
const TITLE_LEVELS: [RegExp, Seniority | null][] = [
  [
    /\b(interns?|internships?|vacation (student|program|programme|placement)s?|vacationers?|(summer|winter|seasonal) (intern|student|clerk)s?|clerkships?|cadets?|cadetships?|work experience|(industry |student |clinical |professional )?placements?|work[- ]integrated learning|WIL|co-?ops?)\b/i,
    "intern",
  ],
  [
    /\b(chief [a-z]+ officer|ceo|cfo|cto|coo|cio|ciso|cmo|vice[- ]president|svp|evp|vp|managing director|executive director|group director|general manager|country manager|head of|SES)\b/i,
    "exec",
  ],
  [/\b(art|creative|account|assistant|associate|technical|program|project|clinical) director\b/i, "lead"],
  [/\bdirector\b/i, "exec"],
  [/\b(assistant (\w+ )?manager|(executive|personal|legal|administrative) assistant)\b/i, null],
  [
    /\b(team lead(er)?|tech(nical)? lead|lead|principal|supervisor|foreman|superintendent|(teacher|nurse|engineer) in charge|(engineering|team|people|nurse unit|unit|group|store|branch|area|regional|site|plant|warehouse|production|workshop|venue|restaurant|centre|center|department|operations|practice|delivery) manager|NUM|EL ?2)\b/i,
    "lead",
  ],
  [
    /\b(senior|snr|sr\.?|leading hand|staff (software |data |machine learning |ml |security |site reliability |platform |backend |frontend |full[- ]?stack )?(engineer|scientist|developer|architect)|EL ?1)\b/i,
    "senior",
  ],
  [/\b(graduates?|grads?|new grad|early[- ]careers?)\b/i, "graduate"],
  [
    /\b(junior|jnr|jr\.?|entry[- ]level|trainees?|traineeships?|apprentices?|apprenticeships?|school leavers?|assistant|(level|grade) (1|i)|APS ?[1-3])\b/i,
    "entry",
  ],
  [/\b(intermediate|mid[- ]level|mid[- ]weight|(level|grade) (2|ii)|APS ?[4-6]|experienced)\b/i, "mid"],
  [/\bII\b/, "mid"], // "Engineer II": upper case only
];

// A normalised title without its stage and seniority words, as matching compares titles: "graduate software engineer"
// and "senior software engineer" are both "software engineer". A title of nothing but such words is kept whole.
export function baseTitle(normalised: string): string {
  const base = normalised
    .replace(STAGE_WORDS, " ")
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(EDGE_PUNCTUATION, "");
  return /\p{L}/u.test(base) ? base : normalised;
}

const STAGE_WORDS = /\b(graduates?|grads?|interns?|internships?|junior|senior|trainees?)\b/g;
const EDGE_PUNCTUATION = /^[\s\-–—|:,/]+|[\s\-–—|:,/]+$/g;

// The first $ amount or range that reads as the job's pay, as the ad writes it: one with a unit ("$45/hr", "$90k p.a.")
// or a salary- or hourly-sized one on a line naming pay. Lines naming another currency are skipped.
export function readPay(text: string): string | null {
  for (const line of text.split("\n")) {
    if (FOREIGN.test(line)) continue;
    const match = PAY.exec(line);
    if (!match || WEEK_OR_MONTH.test(line.slice(match.index + match[0].length))) continue;
    const top = Math.max(...match[0].match(/\d[\d, .]*k?/gi)!.map(amount));
    const unit = match[1];
    const believable = !unit
      ? PAY_WORDS.test(line) && ((top >= 30_000 && top <= 600_000) || (top >= 15 && top <= 150))
      : /h/i.test(unit)
        ? top >= 15 && top <= 250
        : /d/i.test(unit)
          ? top >= 150 && top <= 3_000
          : top >= 30_000 && top <= 600_000;
    if (believable) return match[0].replace(/\s+/g, " ").trim();
  }
  return null;
}

function amount(text: string): number {
  return Number.parseFloat(text.replace(/[, ]/g, "")) * (/k/i.test(text) ? 1_000 : 1);
}

// "$78,000", "$85k"; not "$20 million"
const AMOUNT = String.raw`(?:\d{1,3}(?:, ?\d{3})+|\d+)(?:\.\d+)?\s?k?(?!\d|[,.]\d|\s?(?:m|mill?(?:ion)?|bn?|billion)\b)`;
// "from $78,000 - $85,000 + super per annum", "$45/hr"; group 1: the unit
const PAY = new RegExp(
  String.raw`(?:(?:up to|from)\s+)?\$\s?${AMOUNT}(?:\s*(?:-|–|−|—|to)\s*(?:AU)?\$?\s?${AMOUNT})?(?:\s?\+\s?super\w*)?(?:\s?\+?\s?(?:AUD\s?)?(per hour|p\/?hr?|\/\s?h(?:ou)?r|hourly|per day|p\/?d|\/\s?day|day rate|daily|per annum|p\.?a\.?|per year|\/\s?y(?:ea)?r|annually)(?![a-z]))?`,
  "i",
);
const WEEK_OR_MONTH = /^\s*(?:a|per|\/)\s*(?:week|fortnight|month)|^\s*(?:weekly|fortnightly|monthly)/i; // "$60 a month"
const PAY_WORDS = /\b(salary|pay|rate|remuneration|wage|package|compensation|base|OTE|super\w*|hourly|casual)\b/i;
const FOREIGN = /\b(USD|NZD|CAD|SGD|GBP|EUR)\b|US\$|NZ\$|[£€]/;
