import type { Level } from "../../../resumes/profile.js";

type Stage = "internship" | "graduate";
type Seniority = (typeof SENIORITIES)[number];

export interface JobFacts {
  level?: Level;
  stage?: Stage;
}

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

// Returns: { level: "entry", stage: "internship", employmentType: "internship" } etc. employmentType: the job type the
// title gives, over whatever the board says ("2028 Technology Graduate Program" on a full-time listing is a graduate job).
export function jobFacts(
  title: string,
  description: string,
  employmentType: string | null = null,
): JobFacts & { employmentType?: "internship" | "graduate" } {
  const inAd = experienceSeniority(description);
  const inTitle = titleSeniority(title);
  let seniority = inTitle ?? inAd;
  if (inTitle && inAd && inAd !== "senior" && SENIORITIES.indexOf(inAd) < SENIORITIES.indexOf(inTitle)) {
    seniority = inAd; // the ad asks for less than the title says
  }
  const stage = (seniority && SENIORITY_STAGE[seniority]) ?? (employmentType ? TYPE_STAGE[employmentType] : undefined);
  const facts: JobFacts & { employmentType?: "internship" | "graduate" } = {};
  const level = seniority ? SENIORITY_LEVEL[seniority] : stage ? "entry" : undefined;
  if (level) facts.level = level;
  if (stage) facts.stage = stage;
  if (inTitle === "intern") facts.employmentType = "internship";
  if (inTitle === "graduate") facts.employmentType = "graduate";
  return facts;
}

// Outputs the seniority level ENUM or undefined
function experienceSeniority(description: string): Seniority | undefined {
  let most: number | null = null;
  for (const line of description.split("\n")) {
    if (/\bno (?:prior |previous )?experience (?:is )?(?:necessary|required|needed)\b/i.test(line)) return "entry";
    const match = YEARS_EXPERIENCE.exec(line);
    const years = match ? NUMBER_WORDS.indexOf(match[1]!.toLowerCase()) + 1 || Number(match[1]) : null;
    if (years !== null && years <= 20) most = Math.max(most ?? 0, years);
  }
  if (most === null) return undefined;
  return most >= 5 ? "senior" : most >= 2 ? "mid" : "entry";
}

// The first TITLE_LEVELS pattern the title matches AND null when it names no level.
export function titleSeniority(title: string): Seniority | null {
  for (const [pattern, seniority] of TITLE_LEVELS) if (pattern.test(title)) return seniority;
  return null;
}

// REGEX EXPRESSIONS FOR SEARCHING
const NUMBER_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const COUNT = `\\d{1,2}|${NUMBER_WORDS.join("|")}`;
const YEARS_EXPERIENCE = new RegExp(
  `\\b(${COUNT})\\s*\\+?\\s*(?:(?:-|–|to)\\s*(?:${COUNT})\\s*\\+?\\s*)?(?:\\(\\d+\\)\\s*)?(?:years?|yrs?)['’]?\\s*(?:of\\s+)?(?:[\\w&/'’-]+\\s+){0,5}?(?:experience|exp\\b|practice|post[- ](?:qualification|registration|trade|apprenticeship|graduate|grad|admission))`,
  "i",
);

// KEY: all titles for VALUE: seniority ENUM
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
  [/\bassistant (\w+ )?manager\b/i, "mid"],
  [/\b(executive|personal|legal|administrative) assistant\b/i, null],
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
  [/\bmanager\b/i, "mid"], // a manager title with no level of its own
];

// Normalise title before/for embedding
export function baseTitle(normalised: string): string {
  const base = normalised
    .replace(/\b(graduates?|grads?|interns?|internships?|junior|senior|trainees?)\b/g, " ")
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–—|:,/]+|[\s\-–—|:,/]+$/g, "");
  return /\p{L}/u.test(base) ? base : normalised;
}

// The first $ amount on a line that mentions pay, as the ad writes it: "$90,000 - $110,000 + super", "$45/hr".
export function readPay(text: string): string | null {
  for (const line of text.split("\n")) {
    const match = PAY.exec(line);
    if (match && (match[1] || PAY_WORDS.test(line))) return match[0].replace(/\s+/g, " ").trim();
  }
  return null;
}

// "$78,000", "$85k"; not "$20 million"
const AMOUNT = String.raw`(?:\d{1,3}(?:, ?\d{3})+|\d+)(?:\.\d+)?\s?k?(?!\d|[,.]\d|\s?(?:m|mill?(?:ion)?|bn?|billion)\b)`;
// "from $78,000 - $85,000 + super per annum", "$45/hr"; group 1: the unit
const PAY = new RegExp(
  String.raw`(?:(?:up to|from)\s+)?\$\s?${AMOUNT}(?:\s*(?:-|–|−|—|to)\s*(?:AU)?\$?\s?${AMOUNT})?(?:\s?\+\s?super\w*)?(?:\s?\+?\s?(?:AUD\s?)?(per hour|p\/?hr?|\/\s?h(?:ou)?r|hourly|per day|p\/?d|\/\s?day|day rate|daily|per annum|p\.?a\.?|per year|\/\s?y(?:ea)?r|annually)(?![a-z]))?`,
  "i",
);
const PAY_WORDS = /\b(salary|pay|rate|remuneration|wage|package|compensation|base|OTE|super\w*|hourly|casual)\b/i;
