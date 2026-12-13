import { z } from "zod";
import { type Level, LEVELS } from "../../resumes/profile.js";
import { headingSide, jobDescription } from "./ad.js";

// What a job pays, read from its ad by rules: the first amount the ad states as the job's pay, as a range, an "up to" or
// a "from", per year, hour or day. An amount counts only when the words around it make it pay (a unit after it, a pay
// word before it, or "+ super") and nothing beside it makes it something else (an allowance, a referral bonus, salary
// packaging, revenue, a deal's size, another currency), and only within believable limits. Anything unclear is no pay:
// a missing figure is better than a wrong one.

export const PAY_UNITS = ["year", "hour", "day"] as const;
type PayUnit = (typeof PAY_UNITS)[number];

export interface Pay {
  min?: number;
  max?: number;
  unit: PayUnit;
}

// Believable pay for one job in Australian dollars, by unit.
const LIMITS: Record<PayUnit, [number, number]> = { year: [30_000, 600_000], hour: [15, 250], day: [150, 3_000] };
// The widest believable range: a top more than this many times the bottom is two different things.
const MAX_SPREAD = 3;

const NUMBER = String.raw`(\d{1,3}(?:, ?\d{3})+|\d+)(?:\.(\d{1,4}))?(?:\s?([kK]))?(?![\d,]*\s?(?:m\b|mil|million|b\b|bn\b|billion|%|staff|people|employees|users|customers|clients|students|beds|sites|stores|countries))`;
const CURRENCY = String.raw`(?:AUD\s?\$?|AU\$|A\$|\$)\s?`;
const AMOUNT = new RegExp(String.raw`${CURRENCY}${NUMBER}`, "gi");
// What may join two amounts into a range: "$78,000 - $85,000", "$36–$42", "$80K/yr - $130K/yr", "AUD 180,000 to 190,000".
const RANGE_JOIN = new RegExp(
  String.raw`^\s?(?:p\.?a\.?|/\s?(?:yr|year|hr|hour|h)|hr|ph)?,?\s*(?:-|–|—|−|to|and|up to)\s*(?:${CURRENCY})?${NUMBER}`,
  "i",
);

const UNIT_AFTER: [RegExp, PayUnit][] = [
  [
    /^\+?\s*(?:\+\s*super\w*\s*)?(?:per|an|a|\/|p\/?|each)\s*(?:hour|hr|h)\b|^\+?\s*p\.?\/?h(?:r|our)?\.?(?![a-z])|^\+?\s*hourly\b|^\+?\s*(?:ph|hr)\b/i,
    "hour",
  ],
  [/^\s*(?:per|a|\/|p\/?)\s*(?:day|d)\b|^\s*p\.?d\.?(?![a-z])|^\s*daily\b|^\s*day rate\b/i, "day"],
  [
    /^\s*(?:\+\s*super\w*\s*)?(?:p\.?\s?a\.?(?![a-z])|per annum|per year|per yr|a year|\/\s?(?:yr|year|annum)\b|annually\b|annual\b|pro[- ]?rata)/i,
    "year",
  ],
];
const WEEK_OR_MONTH_AFTER =
  /^\s*(?:per|a|\/|p\/?|each)\s*(?:week|wk|w|month|mth|fortnight|night|shift|session|visit|transaction|deal|referral|person|head)\b|^\s*p\.?\/?w\.?(?![a-z])|^\s*(?:weekly|monthly|fortnightly)\b/i;
const UNIT_BEFORE: [RegExp, PayUnit][] = [
  [/\b(hourly|per hour|hour(ly)? rate|rate per hour|ph rate)\b[^$]{0,20}$/i, "hour"],
  [/\b(day rate|daily rate|per day)\b[^$]{0,20}$/i, "day"],
  [/\b(annual|annum|per year|yearly|salary|package|base|OTE|remuneration|compensation|TRP|TFR|FTE)\b[^$]{0,40}$/i, "year"],
];

// A pay word just before the amount, or a sign of pay just after it.
const PAY_BEFORE =
  /\b(salary|salaries|remuneration|pay|paying|pays|paid|wage|wages|rate|rates|compensation|package|base|OTE|earn|earning|earnings|TRP|TFR|income|hourly|annual|range|level \w+|band \w+|grade \w+|classification|APS ?\d|EL ?\d|HEW ?\d|SES ?\d|VPS ?\d|from|starting|starts|up to|between|circa|approx(imately)?|around|attractive|competitive|negotiable|DOE)\b[^$\n]{0,40}$/i;
const PAY_AFTER =
  /^\s*\)?\s*(?:-\s*\$?[\d,.]+k?\s*)?(?:\(?\s*(?:\+|plus|incl\w*|inc\.?|including|excl\w*|\w+\s+)?\s*(?:super\w*|\d+(?:\.\d+)?% super|base\b|package\b|salary\b|total (?:remuneration|package)|remuneration|OTE\b|TRP\b|TFR\b|p\.?a\.?\b|per annum|\+ ?bonus|neg\w*|DOE))/i;

// Something else, named beside the amount.
const OTHER_BEFORE =
  /\b(allowance|allowances|packaging\s+(of|up to|options|benefits?)|salary packaging|sacrific\w*|tax[- ]?free|meal|meals|entertainment|referral|refer|sign[- ]?on|signing|relocation|bonus|bonuses|incentive|commission|retention|voucher|rebate|discount|reimburse\w*|gift|prize|budget|revenue|turnover|sales of|ARR|ACV|TCV|GWP|AUM|assets|funding|raised|targets?|quota|pipeline|valued|worth|portfolio|projects?\b|contracts?\b|deals?|lending|loans?|transactions?|fees?|price|cost|spend|savings|donat\w*|grant|scholarship|HECS|HELP debt|debt|stipend|award of|prize|fund|investment|capital|market cap|US|USD|United States|NZ|NZD|CAD|SGD|GBP|EUR|HKD|INR|America|Canada|Singapore|Zealand|UK)\b[^$\n]{0,30}$/i;
const OTHER_AFTER =
  /^\s*(?:[-–]\s*\$?[\d,.]+k?\s*)?(?:(?:annual|yearly|total|monthly|marketing|project|capital|operating)\s+)?(?:USD|US\b|NZD|CAD|SGD|GBP|EUR|in (?:annual )?(?:revenue|sales|funding|assets|savings)|of (?:revenue|sales|funding|assets|savings)|revenue|turnover|budget|worth of|projects?\b|contract value|ACV|ARR|AUM|GWP|tax[- ]?free|for (?:every|each|the first)|towards?|reimburs\w*|rebate|discount|off\b|gift|prize|meals?\b|entertainment|to spend|credit|sign[- ]?on)/i;
// A bonus, allowance or the like named after the amount, unless it's added to it ("$95k + bonus", "incl. bonus").
const OTHER_NAMED_AFTER =
  /^(?:(?!\+|\bplus\b|\bincl|\binc\b|\bexcl|\band\b)[^\n]){0,30}?\b(bonus(es)?|incentives?|allowances?|referrals?|vouchers?|commissions?|packaging|sacrifice|rebates?|discounts?|subsid\w*|reimburse\w*|vaccinations?|gift cards?)\b/i;

// A line that names another currency anywhere is about pay somewhere else ("... $62,000 to $141,000 (annualized USD)").
const FOREIGN = /\b(USD|US\$|NZD|NZ\$|CAD|SGD|S\$|GBP|EUR|HKD|INR|JPY|annuali[sz]ed USD|United States|U\.S\.)|[£€¥₹]/;

const ALTERNATIVE = /\bor\b|\s\/\s|;|\b(level|grade|band|classification)\b/i;

export function readPay(text: string): Pay | null {
  for (const line of text.split("\n")) {
    if (!/\$|\bAUD\b/.test(line) || FOREIGN.test(line)) continue;
    // Every amount in the line that reads as pay, with where it starts and ends.
    const found: { pay: Pay; start: number; end: number }[] = [];
    AMOUNT.lastIndex = 0;
    for (let match; (match = AMOUNT.exec(line)); ) {
      const before = line.slice(Math.max(0, match.index - 60), match.index);
      let first = amount(match[1]!, match[2], match[3]);
      let end = match.index + match[0].length;
      let second: number | null = null;
      const join = RANGE_JOIN.exec(line.slice(end));
      if (join) {
        second = amount(join[1]!, join[2], join[3]);
        // "$78-85k", "$85-95,000": the bottom is in thousands too.
        if (first < 1_000 && second >= 1_000 && first * 1_000 <= second) first *= 1_000;
        end += join[0].length;
        AMOUNT.lastIndex = end;
      }
      const after = line.slice(end, end + 60);
      const clause = before.split(/[.;|•]\s|\)\s/).pop()!;
      if (OTHER_BEFORE.test(clause) || OTHER_AFTER.test(after) || OTHER_NAMED_AFTER.test(after) || WEEK_OR_MONTH_AFTER.test(after)) {
        continue;
      }
      // The unit the words say, or the one an amount's size makes plain: thousands a year, under $150 an hour. A week's,
      // a month's or a bonus's size is never a year's or an hour's.
      const top = Math.max(first, second ?? 0);
      let unit = UNIT_AFTER.find(([pattern]) => pattern.test(after))?.[1] ?? null;
      if (!unit && !(top >= 1_000 && top < 20_000)) {
        const named = UNIT_BEFORE.find(([pattern]) => pattern.test(before))?.[1];
        unit = named ? (named === "year" && top < 1_000 ? "hour" : named) : top >= LIMITS.year[0] ? "year" : top <= 150 ? "hour" : null;
      }
      if (!unit) continue;
      if (!PAY_BEFORE.test(before) && !PAY_AFTER.test(after) && !UNIT_AFTER.some(([pattern]) => pattern.test(after))) continue;
      const [low, high] = LIMITS[unit];
      if ([first, second ?? first].some((value) => value < low || value > high)) continue;
      let pay: Pay;
      if (second !== null) {
        if (second < first || second > first * MAX_SPREAD) continue;
        pay = { min: first, max: second, unit };
      } else if (/\bup to\s*$/i.test(before.slice(-12))) pay = { max: first, unit };
      else if (
        /\b(from|starting (at|from)|starts at|min(imum)?( of)?)( (approximately|approx\.?|around|about))?\s*$/i.test(before.slice(-40)) ||
        /\bminimum (salary|pay|rate|wage|base)\b[^$]{0,40}$/i.test(before) ||
        /^\+(?!\s*super)/i.test(after)
      )
        pay = { min: first, unit };
      else pay = { min: first, max: first, unit };
      found.push({ pay, start: match.index, end });
    }
    if (found.length === 0) continue;

    // The line's pay: its first, widened by any alternatives it lists beside it in the same unit ("Level B $129k–$153k
    // or Level C $158k–$182k", "OT/SW ($107k–$123k); RPN ($121k–$131k)").
    let { pay, end } = found[0]!;
    for (const next of found.slice(1)) {
      const gap = line.slice(end, next.start);
      if (next.pay.unit !== pay.unit || !ALTERNATIVE.test(gap) || gap.length > 80) break;
      if (pay.min === undefined || pay.max === undefined || next.pay.min === undefined || next.pay.max === undefined) break;
      pay = { min: Math.min(pay.min, next.pay.min), max: Math.max(pay.max, next.pay.max), unit: pay.unit };
      end = next.end;
    }
    return pay;
  }
  return null;
}

function amount(whole: string, cents: string | undefined, thousands: string | undefined): number {
  const value = Number(whole.replace(/, ?/g, "")) + (cents ? Math.round(Number(`0.${cents}`) * 100) / 100 : 0);
  return thousands ? value * 1_000 : value;
}

// How a card shows pay: "$78k–$85k", "$95k", "Up to $120k", "From $90k", "$40/hr", "$36–$42/hr", "$650/day".
export function payLabel(pay: Pay | null | undefined): string | null {
  if (!pay || (pay.min === undefined && pay.max === undefined)) return null;
  const suffix = pay.unit === "hour" ? "/hr" : pay.unit === "day" ? "/day" : "";
  const [low, high] = [pay.min, pay.max].map((value) => {
    if (value === undefined) return null;
    if (pay.unit === "year") return `$${Math.round(value / 1_000)}k`;
    // Whole dollars without cents, otherwise two decimals: $40, $32.50.
    const rounded = Math.round(value * 100) / 100;
    return `$${Number.isInteger(rounded) ? rounded : rounded.toFixed(2)}`;
  });
  if (!low) return `Up to ${high}${suffix}`;
  if (!high) return `From ${low}${suffix}`;
  return low === high ? `${low}${suffix}` : `${low}–${high}${suffix}`;
}

// What a job's title and ad say about who can do it, read by regular expressions as the job is saved and kept in
// raw_data.facts: its level, stage and pay. A fact the ad doesn't state is
// left out, so {} is an ad that states none.

// How senior a title or ad reads, finest first: stored as a level (entry, mid or senior, as profiles have) and, for
// interns and graduates, a stage.
const SENIORITIES = ["intern", "graduate", "entry", "mid", "senior", "lead", "exec"] as const;
type Seniority = (typeof SENIORITIES)[number];

// Whether the job is for students (an internship, vacation program, clerkship, cadetship, placement or work integrated
// learning) or new graduates (a graduate program or intake).
const STAGES = ["internship", "graduate"] as const;
type Stage = (typeof STAGES)[number];
const LEADS = ["lead", "exec"] as const;
type Leads = (typeof LEADS)[number];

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
// The job types (metadata.ts) that make a stage when the title names none.
const TYPE_STAGE: Record<string, Stage> = { internship: "internship", cadetship: "internship", graduate: "graduate" };

export interface JobFacts {
  level?: Level;
  stage?: Stage;
  leads?: Leads; // a senior title over people: lead (a team) or exec (head of, director, C-level)
  pay?: Pay; // what the ad says it pays (pay.ts)
}

// Facts as stored: anything unreadable is dropped rather than failing.
const StoredFactsSchema = z.object({
  level: z.enum(LEVELS).optional().catch(undefined),
  stage: z.enum(STAGES).optional().catch(undefined),
  leads: z.enum(LEADS).optional().catch(undefined),
  pay: z
    .object({ min: z.number().positive().optional(), max: z.number().positive().optional(), unit: z.enum(PAY_UNITS) })
    .refine((pay) => pay.min !== undefined || pay.max !== undefined)
    .optional()
    .catch(undefined),
});

export function readJobFacts(stored: unknown): JobFacts {
  const parsed = StoredFactsSchema.safeParse(stored ?? {});
  return parsed.success ? compact(parsed.data) : {};
}

// The facts of a job with this title, stored board data and job type (metadata.ts). Its stage is its title's or, when
// the title names none, its job type's; a job with a stage is entry level unless its title says otherwise.
export function jobFacts(title: string, raw: unknown, employmentType: string | null = null): JobFacts {
  const description = jobDescription(raw);

  // The ad as statements: each sentence of it, with the section it's in: what the job requires, what it involves, or the
  // opening before any heading. desirable: under a heading for what's only wanted ("Desirable", "Nice to have").
  const statements: { text: string; side: Side; desirable: boolean }[] = [];
  let side: Side | "boilerplate" = "opening";
  let desirable = false;
  for (const line of description.split("\n")) {
    const text = line.replace(BULLET, "").trim();
    if (!text) continue;
    const heading = headingSide(line);
    if (heading) {
      side = heading;
      desirable = heading === "requires" && DESIRABLE_HEADING.test(text);
    }
    if (side === "boilerplate" || NOT_A_REQUIREMENT_LINE.test(text)) continue;
    for (const sentence of text.split(SENTENCE_END)) if (sentence.trim()) statements.push({ text: sentence.trim(), side, desirable });
  }

  // When candidates must have studied, which only sets a level: graduated from..to (inclusive), in their penultimate or
  // final year, or graduated within the last recentYears years. Any one of them is enough.
  const graduation: { from?: number; to?: number; penultimate?: true; finalYear?: true; recentYears?: number } = {};
  const years: number[] = [];
  for (const statement of statements) {
    const { text } = statement;
    if (statement.desirable || NOT_FOR_THEM.test(text) || SOFT.test(text) || SCHOOL.test(text)) continue;
    // "1-2 years in sales or recently graduated": experience is the other way in.
    if (/\bexperience\b/i.test(text) && /\bor\b/i.test(text)) continue;
    if (!RESTRICTS.test(text) && statement.side !== "requires") continue;
    const within = WITHIN_YEARS.exec(text);
    if (within) graduation.recentYears = Math.max(graduation.recentYears ?? 0, wordNumber(within[1] ?? within[2]!));
    if (PENULTIMATE.test(text)) graduation.penultimate = true;
    if (FINAL_YEAR.test(text) && !OR_COMPLETED.test(text)) {
      graduation.finalYear = true;
      if (RECENT.test(text)) graduation.recentYears ??= 2;
    }
    if (RECENT.test(text) && ONLY.test(text) && !FINAL_YEAR.test(text)) graduation.recentYears ??= 2;
    for (const pattern of [YEAR_RANGE_GRADUATES, GRADUATED_IN, YEAR_GRADUATES]) {
      const match = pattern.exec(text);
      if (!match) continue;
      years.push(...[match[1], match[2]].filter((year): year is string => year !== undefined).map(Number));
      break;
    }
  }
  if (years.length > 0) {
    graduation.from = Math.min(...years);
    graduation.to = Math.max(...years);
  }

  // The level a title that names none implies: a graduation window's, or the years of experience the ad asks for. Years
  // only wished for ("ideally 3+ years", "would suit someone with 3-7 years") still say what level the job is pitched at,
  // so they count without a word that makes them a must.
  let stated: Seniority | undefined;
  if (Object.keys(graduation).length > 0) {
    stated = graduation.penultimate && !graduation.finalYear && !graduation.recentYears ? "intern" : "graduate";
  } else {
    let experience: number | null = null;
    for (const statement of statements) {
      if (statement.side === "involves") continue;
      if (NO_EXPERIENCE.test(statement.text)) {
        stated = "entry";
        break;
      }
      const match = YEARS_EXPERIENCE.exec(statement.text) ?? YEARS_IN_ROLE.exec(statement.text);
      if (!match) continue;
      // The clause of the statement (between commas, semicolons and brackets) that holds the years.
      const start = Math.max(...[",", ";", "(", ")"].map((mark) => statement.text.slice(0, match.index).lastIndexOf(mark))) + 1;
      const ends = [",", ";", "(", ")"].map((mark) => statement.text.indexOf(mark, match.index)).filter((at) => at !== -1);
      if (OBTAINABLE.test(statement.text.slice(start, ends.length > 0 ? Math.min(...ends) : statement.text.length))) continue;
      if (OURS.test(statement.text.slice(Math.max(0, match.index - 40), match.index))) continue;
      if (statement.side === "opening" && !ABOUT_THEM.test(statement.text)) continue;
      const least = wordNumber(match[1]!);
      if (least <= 20) experience = Math.max(experience ?? 0, least);
    }
    if (stated === undefined && experience !== null) stated = experience >= 5 ? "senior" : experience >= 2 ? "mid" : "entry";
  }

  // The job's level: its title's, unless its ad states a lower one (years asked go no higher than senior, so they never
  // put a lead or executive below their title). A manager whose title names no level of its own (a Marketing Manager,
  // an Assistant Store Manager) is the level its ad states, and mid without one.
  const titled = titleSeniority(title);
  const lower = stated !== undefined && stated !== "senior" && SENIORITIES.indexOf(stated) < SENIORITIES.indexOf(titled ?? "intern");
  const graded = titled ? (lower ? stated : titled) : MANAGER.test(title) ? (stated ?? "mid") : stated;
  const stage = (graded && SENIORITY_STAGE[graded]) ?? (employmentType ? TYPE_STAGE[employmentType] : undefined);
  return compact({
    level: graded ? SENIORITY_LEVEL[graded] : stage ? "entry" : undefined,
    stage,
    leads: graded === "lead" || graded === "exec" ? graded : undefined,
    pay: readPay(description) ?? undefined,
  });
}

function compact<T extends object>(facts: T): T {
  return Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)) as T;
}

// ---- The ad as statements ----

type Side = "requires" | "involves" | "opening";

const DESIRABLE_HEADING = /^\W*(desirabl\w*|preferred|nice[- ]to[- ]haves?|bonus( points)?|highly regarded|advantageous|ideally)\b/i;
// A sentence ends at ., ! or ? before a capital, except after an abbreviation.
const SENTENCE_END = /(?<!\b(?:e\.g|i\.e|etc|incl|approx|no|vs|dr|mr|ms|mrs|st|min|max))(?<=[.!?])\s+(?=["“'(]?[A-Z0-9])/;
const BULLET = /^\s*[-•*●▪◦·–]\s*/;
// Equal opportunity and privacy lines name citizenship, checks and registrations without asking for them.
const NOT_A_REQUIREMENT_LINE =
  /\b(without regard to|regardless of|discriminat\w*|equal (employment )?opportunit\w*|national origin|citizenship status|privacy (policy|statement|collection))\b/i;

// ---- Words that make a statement only a wish ----

// Only wanted, or only an example.
const SOFT =
  /\b(desirabl\w*|preferr\w*|advantag\w*|highly (regarded|valued|desirable|looked upon)|well regarded|nice[- ]to[- ]have|bonus|ideally|beneficial|a plus|an asset|not (essential|required|mandatory|necessary|needed)|welcome[ds]?|favourabl\w*|favorabl\w*|encourag\w*|may (include|require|be (required|needed|asked))|(will|may|can) (also )?be considered|e\.g\.?|for example|such as|optional|(as|where|if) applicable)(?![\w-])/i;
// Not had yet: something they can get once hired, or are working towards.
const OBTAINABLE =
  /\b(working towards?|studying towards?|progress(ing)? towards?|willing(ness)? to (obtain|get|complete|undertake|undergo|apply)|abilit(y|ies) to (obtain|get|gain|hold|achieve|undergo)|(able|capable) (to|of) (obtain|get|gain|hold|achieve)\w*|(obtain|obtaining|gain|gaining|get)( and| &) (maintain|retain|hold|keep)|eligib\w* (for|to)|or eligib\w*|prior to (commencement|commencing|starting|your start)|before (commencement|commencing|starting|you start)|(we|we'll|we will|will) (support|assist|help|sponsor|pay|cover|provide|arrange|organise|organize)\b|support (you )?(to|with|in) (obtain|get|gain|complet)|(obtain|obtained|gain|gained) (upon|after|once|within|on)|in the process of|pre-?employment|or (the )?(abilit(y|ies)|eligibility|willingness)|gain and be able|underway|under way|in progress|near(ing)? completion|(partly|partially) (completed|qualified)|(currently )?(undertaking|pursuing|completing)|commenced|(intention|intend\w*|plan\w*) to (undertake|commence|complete|start|study))\b/i;

// ---- Seniority ----

// Tried in order: the first that matches the title gives its level, and null a title that names no level of its own.
const TITLE_LEVELS: [RegExp, Seniority | null][] = [
  [
    /\b(interns?|internships?|vacation (student|program|programme|placement)s?|vacationers?|(summer|winter|seasonal) (intern|student|clerk)s?|clerkships?|cadets?|cadetships?|work experience|(industry |student |clinical |professional )?placements?|work[- ]integrated learning|WIL|co-?ops?)\b/i,
    "intern",
  ],
  [/\bfuneral director\b/i, null],
  [
    /\b(chief [a-z]+ officer|ceo|cfo|cto|coo|cio|ciso|cmo|vice[- ]president|svp|evp|vp|managing director|executive director|group director|general manager|country manager|head of|SES)\b/i,
    "exec",
  ],
  [/\b(art|creative|account|assistant|associate|technical|program|project|clinical) director\b/i, "lead"],
  [/\bdirector\b/i, "exec"],
  [/\blead (generation|gen|qualification)\b/i, null],
  [/\b(assistant (\w+ )?manager|(executive|personal|legal|administrative) assistant)\b/i, null],
  [
    /\b(team lead(er)?|tech(nical)? lead|lead|principal|supervisor|foreman|superintendent|(teacher|nurse|engineer) in charge|(engineering|team|people|nurse unit|unit|group|store|branch|area|regional|site|plant|warehouse|production|workshop|venue|restaurant|centre|center|department|operations|practice|delivery) manager|NUM|EL ?2)\b/i,
    "lead",
  ],
  [
    /\b(senior|snr|sr\.?|leading hand|staff (software |data |machine learning |ml |security |site reliability |platform |backend |frontend |full[- ]?stack )?(engineer|scientist|developer|architect)|EL ?1)\b/i,
    "senior",
  ],
  [
    /\b(graduate (recruit\w*|talent|attraction|acquisition|marketing|campus)|graduate program(me)? (manager|coordinator|lead|officer|specialist|advisor|partner)|(post|under)graduate (certificate|diploma) )/i,
    null,
  ],
  [/\b(graduates?|grads?|new grad|early[- ]careers?)\b/i, "graduate"],
  [
    /\b(junior|jnr|jr\.?|entry[- ]level|trainees?|traineeships?|apprentices?|apprenticeships?|school leavers?|assistant|(level|grade) (1|i)|APS ?[1-3])\b/i,
    "entry",
  ],
  [/\b(intermediate|mid[- ]level|mid[- ]weight|(level|grade) (2|ii)|APS ?[4-6]|experienced)\b/i, "mid"],
  [/\bII\b/, "mid"], // "Engineer II": upper case only, so "ii" in a word list isn't read
];

// A placement or work integrated learning named beside a staff role ("Placement Coordinator", "Advisor Employability
// and Work Integrated Learning (WIL)", "Placement Support Consultant") is a job running the program, not a place in it,
// and an "interim placement" is a recruiter's temporary role: neither makes the title a student's.
const PROGRAM_WORDS = /\b((industry |student |clinical |professional |interim )?placements?|work[- ]integrated learning|WIL)\b/gi;
const PROGRAM_STAFF =
  /\b(advis[eo]rs?|coordinators?|co-ordinators?|officers?|managers?|facilitators?|supervisors?|consultants?|specialists?|support|administrators?|recruiters?|lead|leaders?)\b|\binterim placements?\b/i;

export function titleSeniority(title: string): Seniority | null {
  const read = PROGRAM_STAFF.test(title) ? title.replace(PROGRAM_WORDS, " ") : title;
  for (const [pattern, level] of TITLE_LEVELS) if (pattern.test(read)) return level;
  return null;
}

const MANAGER = /\bmanager\b/i;

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const COUNT = "\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten";
const YEARS_EXPERIENCE = new RegExp(
  `\\b(${COUNT})\\s*\\+?\\s*(?:(?:-|–|to)\\s*(?:${COUNT})\\s*\\+?\\s*)?(?:\\(\\d+\\)\\s*)?(?:years?|yrs?)['’]?\\s*(?:of\\s+)?(?:[\\w&/'’-]+\\s+){0,5}?(?:experience|exp\\b|practice|post[- ](?:qualification|registration|trade|apprenticeship|graduate|grad|admission))`,
  "i",
);
// "2+ years in an IT support or helpdesk role": years in a role, which say experience without the word.
const YEARS_IN_ROLE = new RegExp(
  `\\b(${COUNT})\\s*\\+?\\s*(?:(?:-|–|to)\\s*(?:${COUNT})\\s*\\+?\\s*)?(?:years?|yrs?)['’]?\\s+(?:in|as|within)\\s+[^.;:]{0,60}?\\b(?:roles?|positions?|capacity)\\b`,
  "i",
);
// The employer's own years ("our 15 years of experience"), not ones asked for.
const OURS = /\b(our|we have|we've|we bring|boasts?|boasting)\b/i;
const ABOUT_THEM =
  /\b(you|your|candidates?|applicants?|minimum|at least|must|required|essential|need|suit|suited|ideal|ideally|looking for|seeking|someone)\b/i;
const NO_EXPERIENCE = /\bno (?:prior |previous )?experience (?:is )?(?:necessary|required|needed)\b/i;

// ---- Graduation window ----

const YEAR = "20[1-3]\\d";
const YEAR_RANGE_GRADUATES = new RegExp(`\\b(${YEAR})\\s*(?:\\/|–|-|or|and|&|to)\\s*(${YEAR})\\s+grad(?:uate)?s\\b`, "i");
const YEAR_GRADUATES = new RegExp(`\\b(${YEAR})\\s+grad(?:uate)?s\\b(?!\\s*program)`, "i");
const GRADUATED_IN = new RegExp(
  `\\b(?:graduat(?:ed|ing|e)|complet(?:ed|ing|e)|finish(?:ed|ing))\\b[^.]{0,40}?\\b(?:in|between|from|during|by)\\s+(?:year\\s+)?(${YEAR})(?:\\s*(?:or|and|-|–|to|\\/)\\s*(?:be\\s+(?:graduating|completing)\\s+in\\s+)?(${YEAR}))?`,
  "i",
);
const WITHIN_YEARS = new RegExp(
  `\\b(?:graduated|completed|finished)\\b[^.]{0,60}?\\bwithin (?:the )?(?:last|past)\\s+(${COUNT})\\s+years?\\b|\\bwithin (${COUNT}) years? of (?:graduat|completing)`,
  "i",
);
const PENULTIMATE = /(?<!pre-|pre )\bpenultimate\b/i;
const FINAL_YEAR = /\bfinal[- ]year\b(?! apprentice)|\b(?:in|of|completing) (?:your|their) final year\b/i;
const RECENT = /\brecent(?:ly)? (?:graduat\w*|completed)\b/i;
// "Final year, or have completed a degree": any graduate, so no window.
const OR_COMPLETED =
  /\bor (?:have )?(?:completed|finished|graduated)\b(?![^.]{0,60}\b(?:recent|within|last|past)\b)|\b(?:completed|finished) or (?:currently )?(?:in )?(?:your |their )?final\b/i;
const RESTRICTS =
  /\b(must|need to|required?|eligib\w*|to qualify|open to|only|be in|currently|you('re| are)|will be in|have (recently )?(completed|graduated)|graduat(ed|ing) (in|between|from|within))\b/i;
// "Recent graduates" is often only who an ad has in mind ("we're seeking a recent graduate"): it's a window only when
// said to be one.
const ONLY = /\b(must|only|eligib\w*|to apply|restricted to|need to (have|be)|required?)\b/i;
const NOT_FOR_THEM = /^\s*(if|whether) you\b|\b(not be considered|will not|won't|not eligible|ineligible)\b/i;
const SCHOOL = /\b(high school|secondary school|secondary college|year 12|HSC|VCE|ATAR|school leavers?)\b/i;

function wordNumber(text: string): number {
  return NUMBER_WORDS[text.toLowerCase()] ?? Number(text);
}
