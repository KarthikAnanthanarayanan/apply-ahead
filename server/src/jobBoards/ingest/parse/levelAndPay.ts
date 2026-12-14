// Reads a job's level (entry, mid, senior), stage (internship, graduate), leads and pay from its title and ad.
import type { Level } from "../../../resumes/profile.js";

type PayUnit = "year" | "hour" | "day";
type Stage = "internship" | "graduate";
type Seniority = (typeof SENIORITIES)[number];

export interface Pay {
  min?: number;
  max?: number;
  unit: PayUnit;
}

export interface JobFacts {
  level?: Level;
  stage?: Stage;
  leads?: "lead" | "exec"; // a senior title over people: a team (lead) or a whole area (exec)
  pay?: Pay;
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
  const statements = adStatements(description);
  const inAd = graduationSeniority(statements) ?? experienceSeniority(statements);
  const inTitle = titleSeniority(title);
  let seniority: Seniority | undefined;
  if (inTitle) {
    const adIsLower = inAd && inAd !== "senior" && SENIORITIES.indexOf(inAd) < SENIORITIES.indexOf(inTitle);
    seniority = adIsLower ? inAd : inTitle;
  } else seniority = MANAGER.test(title) ? (inAd ?? "mid") : inAd;
  const stage = (seniority && SENIORITY_STAGE[seniority]) ?? (employmentType ? TYPE_STAGE[employmentType] : undefined);
  return compact({
    level: seniority ? SENIORITY_LEVEL[seniority] : stage ? "entry" : undefined,
    stage,
    leads: seniority === "lead" || seniority === "exec" ? seniority : undefined,
    pay: readPay(description) ?? undefined,
  });
}

const MANAGER = /\bmanager\b/i;

function compact<T extends object>(facts: T): T {
  return Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)) as T;
}

// The ad's sentences, without bullets and equal opportunity or privacy lines.
function adStatements(description: string): string[] {
  const statements: string[] = [];
  for (const line of description.split("\n")) {
    const text = line.replace(BULLET, "").trim();
    if (!text || NOT_A_REQUIREMENT_LINE.test(text)) continue;
    for (const sentence of text.split(SENTENCE_END)) if (sentence.trim()) statements.push(sentence.trim());
  }
  return statements;
}

const BULLET = /^\s*[-•*●▪◦·–]\s*/;
// A sentence ends at ., ! or ? before a capital, except after an abbreviation.
const SENTENCE_END = /(?<!\b(?:e\.g|i\.e|etc|incl|approx|no|vs|dr|mr|ms|mrs|st|min|max))(?<=[.!?])\s+(?=["“'(]?[A-Z0-9])/;
const NOT_A_REQUIREMENT_LINE =
  /\b(without regard to|regardless of|discriminat\w*|equal (employment )?opportunit\w*|national origin|citizenship status|privacy (policy|statement|collection))\b/i;

// When the ad says when candidates must study or have graduated: an intern when only the penultimate year is named,
// else a graduate. undefined when it doesn't say.
function graduationSeniority(statements: string[]): Seniority | undefined {
  let any = false;
  let penultimate = false;
  let finalYear = false;
  let recent = false;
  for (const text of statements) {
    if (NOT_FOR_THEM.test(text) || SOFT.test(text) || SCHOOL.test(text)) continue;
    if (/\bexperience\b/i.test(text) && /\bor\b/i.test(text)) continue; // "1-2 years in sales or recently graduated"
    if (WITHIN_YEARS.test(text)) any = recent = true;
    if (PENULTIMATE.test(text)) any = penultimate = true;
    if (FINAL_YEAR.test(text) && !OR_COMPLETED.test(text)) {
      any = finalYear = true;
      if (RECENT.test(text)) recent = true;
    }
    if (RECENT.test(text) && ONLY.test(text) && !FINAL_YEAR.test(text)) any = recent = true;
    if (YEAR_RANGE_GRADUATES.test(text) || GRADUATED_IN.test(text) || YEAR_GRADUATES.test(text)) any = true;
  }
  if (!any) return undefined;
  return penultimate && !finalYear && !recent ? "intern" : "graduate";
}

const COUNT = "\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten";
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
// "Final year, or have completed a degree": any graduate.
const OR_COMPLETED =
  /\bor (?:have )?(?:completed|finished|graduated)\b(?![^.]{0,60}\b(?:recent|within|last|past)\b)|\b(?:completed|finished) or (?:currently )?(?:in )?(?:your |their )?final\b/i;
// "Recent graduates" counts only when it's a condition, not just who the ad has in mind.
const ONLY = /\b(must|only|eligib\w*|to apply|restricted to|need to (have|be)|required?)\b/i;
const NOT_FOR_THEM = /^\s*(if|whether) you\b|\b(not be considered|will not|won't|not eligible|ineligible)\b/i;
const SCHOOL = /\b(high school|secondary school|secondary college|year 12|HSC|VCE|ATAR|school leavers?)\b/i;
// Only wanted, or only an example.
const SOFT =
  /\b(desirabl\w*|preferr\w*|advantag\w*|highly (regarded|valued|desirable|looked upon)|well regarded|nice[- ]to[- ]have|bonus|ideally|beneficial|a plus|an asset|not (essential|required|mandatory|necessary|needed)|welcome[ds]?|favourabl\w*|favorabl\w*|encourag\w*|may (include|require|be (required|needed|asked))|(will|may|can) (also )?be considered|e\.g\.?|for example|such as|optional|(as|where|if) applicable)(?![\w-])/i;

// The most years of experience the ad asks for, wished-for ones included: 5+ is senior, 2+ mid, less entry. "No
// experience required" is entry. undefined when it names no years.
function experienceSeniority(statements: string[]): Seniority | undefined {
  let most: number | null = null;
  for (const statement of statements) {
    if (NO_EXPERIENCE.test(statement)) return "entry";
    const match = YEARS_EXPERIENCE.exec(statement) ?? YEARS_IN_ROLE.exec(statement);
    if (!match) continue;
    // Years they can get once hired, in the clause (between commas, semicolons and brackets) that holds them, or the
    // employer's own years, aren't asked for.
    const start = Math.max(...CLAUSE_MARKS.map((mark) => statement.slice(0, match.index).lastIndexOf(mark))) + 1;
    const ends = CLAUSE_MARKS.map((mark) => statement.indexOf(mark, match.index)).filter((at) => at !== -1);
    if (OBTAINABLE.test(statement.slice(start, ends.length > 0 ? Math.min(...ends) : statement.length))) continue;
    if (OURS.test(statement.slice(Math.max(0, match.index - 40), match.index))) continue;
    const years = NUMBER_WORDS[match[1]!.toLowerCase()] ?? Number(match[1]);
    if (years <= 20) most = Math.max(most ?? 0, years);
  }
  if (most === null) return undefined;
  return most >= 5 ? "senior" : most >= 2 ? "mid" : "entry";
}

const CLAUSE_MARKS = [",", ";", "(", ")"];
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const YEARS_EXPERIENCE = new RegExp(
  `\\b(${COUNT})\\s*\\+?\\s*(?:(?:-|–|to)\\s*(?:${COUNT})\\s*\\+?\\s*)?(?:\\(\\d+\\)\\s*)?(?:years?|yrs?)['’]?\\s*(?:of\\s+)?(?:[\\w&/'’-]+\\s+){0,5}?(?:experience|exp\\b|practice|post[- ](?:qualification|registration|trade|apprenticeship|graduate|grad|admission))`,
  "i",
);
// "2+ years in an IT support or helpdesk role"
const YEARS_IN_ROLE = new RegExp(
  `\\b(${COUNT})\\s*\\+?\\s*(?:(?:-|–|to)\\s*(?:${COUNT})\\s*\\+?\\s*)?(?:years?|yrs?)['’]?\\s+(?:in|as|within)\\s+[^.;:]{0,60}?\\b(?:roles?|positions?|capacity)\\b`,
  "i",
);
// "our 15 years of experience"
const OURS = /\b(our|we have|we've|we bring|boasts?|boasting)\b/i;
const NO_EXPERIENCE = /\bno (?:prior |previous )?experience (?:is )?(?:necessary|required|needed)\b/i;
// Something they can get once hired, or are working towards.
const OBTAINABLE =
  /\b(working towards?|studying towards?|progress(ing)? towards?|willing(ness)? to (obtain|get|complete|undertake|undergo|apply)|abilit(y|ies) to (obtain|get|gain|hold|achieve|undergo)|(able|capable) (to|of) (obtain|get|gain|hold|achieve)\w*|(obtain|obtaining|gain|gaining|get)( and| &) (maintain|retain|hold|keep)|eligib\w* (for|to)|or eligib\w*|prior to (commencement|commencing|starting|your start)|before (commencement|commencing|starting|you start)|(we|we'll|we will|will) (support|assist|help|sponsor|pay|cover|provide|arrange|organise|organize)\b|support (you )?(to|with|in) (obtain|get|gain|complet)|(obtain|obtained|gain|gained) (upon|after|once|within|on)|in the process of|pre-?employment|or (the )?(abilit(y|ies)|eligibility|willingness)|gain and be able|underway|under way|in progress|near(ing)? completion|(partly|partially) (completed|qualified)|(currently )?(undertaking|pursuing|completing)|commenced|(intention|intend\w*|plan\w*) to (undertake|commence|complete|start|study))\b/i;

// The first TITLE_LEVELS pattern the title matches; null when it names no level.
export function titleSeniority(title: string): Seniority | null {
  // "Placement Coordinator" runs a placement program rather than being a place in it.
  const read = PROGRAM_STAFF.test(title) ? title.replace(PROGRAM_WORDS, " ") : title;
  for (const [pattern, seniority] of TITLE_LEVELS) if (pattern.test(read)) return seniority;
  return null;
}

const PROGRAM_WORDS = /\b((industry |student |clinical |professional |interim )?placements?|work[- ]integrated learning|WIL)\b/gi;
const PROGRAM_STAFF =
  /\b(advis[eo]rs?|coordinators?|co-ordinators?|officers?|managers?|facilitators?|supervisors?|consultants?|specialists?|support|administrators?|recruiters?|lead|leaders?)\b|\binterim placements?\b/i;
// In order; null: a title that names no level ("Funeral Director", "Lead Generation", "Assistant Manager").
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
  [/\bII\b/, "mid"], // "Engineer II": upper case only
];

// The first line that states the job's pay: an amount with a unit after it, a pay word before it or "+ super", nothing
// beside it naming something else (an allowance, revenue, another currency), and within believable limits. A line
// listing alternatives ("Level B $129k–$153k or Level C $158k–$182k") gives their whole range.
export function readPay(text: string): Pay | null {
  for (const line of text.split("\n")) {
    if (!/\$|\bAUD\b/.test(line) || FOREIGN.test(line)) continue;
    const found: { pay: Pay; start: number; end: number }[] = [];
    AMOUNT.lastIndex = 0;
    for (let match; (match = AMOUNT.exec(line)); ) {
      let first = parseAmount(match[1]!, match[2], match[3]);
      let second: number | null = null;
      let end = match.index + match[0].length;
      const join = RANGE_JOIN.exec(line.slice(end));
      if (join) {
        second = parseAmount(join[1]!, join[2], join[3]);
        if (first < 1_000 && second >= 1_000 && first * 1_000 <= second) first *= 1_000; // "$78-85k"
        end += join[0].length;
        AMOUNT.lastIndex = end;
      }
      const before = line.slice(Math.max(0, match.index - 60), match.index);
      const after = line.slice(end, end + 60);
      const clause = before.split(/[.;|•]\s|\)\s/).pop()!;
      if (OTHER_BEFORE.test(clause) || OTHER_AFTER.test(after) || OTHER_NAMED_AFTER.test(after) || WEEK_OR_MONTH_AFTER.test(after)) {
        continue;
      }
      const unitAfter = UNIT_AFTER.find(([pattern]) => pattern.test(after))?.[1];
      const unit = unitAfter ?? unitFromBefore(before, Math.max(first, second ?? 0));
      if (!unit) continue;
      if (!unitAfter && !PAY_BEFORE.test(before) && !PAY_AFTER.test(after)) continue;
      const [low, high] = BELIEVABLE_PAY[unit];
      if ([first, second ?? first].some((value) => value < low || value > high)) continue;
      let pay: Pay;
      if (second !== null) {
        if (second < first || second > first * MAX_SPREAD) continue;
        pay = { min: first, max: second, unit };
      } else if (/\bup to\s*$/i.test(before.slice(-12))) pay = { max: first, unit };
      else if (FROM.test(before.slice(-40)) || MINIMUM.test(before) || /^\+(?!\s*super)/i.test(after)) pay = { min: first, unit };
      else pay = { min: first, max: first, unit };
      found.push({ pay, start: match.index, end });
    }
    if (found.length === 0) continue;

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

// With no unit after the amount: the one named before it, else the one its size makes plain (thousands a year, up to
// $150 an hour). $1,000 to $19,999 is a week's or a month's, never a unit.
function unitFromBefore(before: string, top: number): PayUnit | null {
  if (top >= 1_000 && top < 20_000) return null;
  const named = UNIT_BEFORE.find(([pattern]) => pattern.test(before))?.[1];
  if (named) return named === "year" && top < 1_000 ? "hour" : named;
  if (top >= BELIEVABLE_PAY.year[0]) return "year";
  return top <= 150 ? "hour" : null;
}

function parseAmount(whole: string, cents: string | undefined, thousands: string | undefined): number {
  const value = Number(whole.replace(/, ?/g, "")) + (cents ? Math.round(Number(`0.${cents}`) * 100) / 100 : 0);
  return thousands ? value * 1_000 : value;
}

const BELIEVABLE_PAY: Record<PayUnit, [number, number]> = { year: [30_000, 600_000], hour: [15, 250], day: [150, 3_000] };
const MAX_SPREAD = 3; // a range's top over this many times its bottom is two different things

const NUMBER = String.raw`(\d{1,3}(?:, ?\d{3})+|\d+)(?:\.(\d{1,4}))?(?:\s?([kK]))?(?![\d,]*\s?(?:m\b|mil|million|b\b|bn\b|billion|%|staff|people|employees|users|customers|clients|students|beds|sites|stores|countries))`;
const CURRENCY = String.raw`(?:AUD\s?\$?|AU\$|A\$|\$)\s?`;
const AMOUNT = new RegExp(String.raw`${CURRENCY}${NUMBER}`, "gi");
// "$78,000 - $85,000", "$36–$42", "$80K/yr - $130K/yr", "AUD 180,000 to 190,000"
const RANGE_JOIN = new RegExp(
  String.raw`^\s?(?:p\.?a\.?|/\s?(?:yr|year|hr|hour|h)|hr|ph)?,?\s*(?:-|–|—|−|to|and|up to)\s*(?:${CURRENCY})?${NUMBER}`,
  "i",
);
const FROM = /\b(from|starting (at|from)|starts at|min(imum)?( of)?)( (approximately|approx\.?|around|about))?\s*$/i;
const MINIMUM = /\bminimum (salary|pay|rate|wage|base)\b[^$]{0,40}$/i;
const ALTERNATIVE = /\bor\b|\s\/\s|;|\b(level|grade|band|classification)\b/i;
// A line naming another currency anywhere is about pay somewhere else.
const FOREIGN = /\b(USD|US\$|NZD|NZ\$|CAD|SGD|S\$|GBP|EUR|HKD|INR|JPY|annuali[sz]ed USD|United States|U\.S\.)|[£€¥₹]/;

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
const PAY_BEFORE =
  /\b(salary|salaries|remuneration|pay|paying|pays|paid|wage|wages|rate|rates|compensation|package|base|OTE|earn|earning|earnings|TRP|TFR|income|hourly|annual|range|level \w+|band \w+|grade \w+|classification|APS ?\d|EL ?\d|HEW ?\d|SES ?\d|VPS ?\d|from|starting|starts|up to|between|circa|approx(imately)?|around|attractive|competitive|negotiable|DOE)\b[^$\n]{0,40}$/i;
const PAY_AFTER =
  /^\s*\)?\s*(?:-\s*\$?[\d,.]+k?\s*)?(?:\(?\s*(?:\+|plus|incl\w*|inc\.?|including|excl\w*|\w+\s+)?\s*(?:super\w*|\d+(?:\.\d+)?% super|base\b|package\b|salary\b|total (?:remuneration|package)|remuneration|OTE\b|TRP\b|TFR\b|p\.?a\.?\b|per annum|\+ ?bonus|neg\w*|DOE))/i;
const OTHER_BEFORE =
  /\b(allowance|allowances|packaging\s+(of|up to|options|benefits?)|salary packaging|sacrific\w*|tax[- ]?free|meal|meals|entertainment|referral|refer|sign[- ]?on|signing|relocation|bonus|bonuses|incentive|commission|retention|voucher|rebate|discount|reimburse\w*|gift|prize|budget|revenue|turnover|sales of|ARR|ACV|TCV|GWP|AUM|assets|funding|raised|targets?|quota|pipeline|valued|worth|portfolio|projects?\b|contracts?\b|deals?|lending|loans?|transactions?|fees?|price|cost|spend|savings|donat\w*|grant|scholarship|HECS|HELP debt|debt|stipend|award of|prize|fund|investment|capital|market cap|US|USD|United States|NZ|NZD|CAD|SGD|GBP|EUR|HKD|INR|America|Canada|Singapore|Zealand|UK)\b[^$\n]{0,30}$/i;
const OTHER_AFTER =
  /^\s*(?:[-–]\s*\$?[\d,.]+k?\s*)?(?:(?:annual|yearly|total|monthly|marketing|project|capital|operating)\s+)?(?:USD|US\b|NZD|CAD|SGD|GBP|EUR|in (?:annual )?(?:revenue|sales|funding|assets|savings)|of (?:revenue|sales|funding|assets|savings)|revenue|turnover|budget|worth of|projects?\b|contract value|ACV|ARR|AUM|GWP|tax[- ]?free|for (?:every|each|the first)|towards?|reimburs\w*|rebate|discount|off\b|gift|prize|meals?\b|entertainment|to spend|credit|sign[- ]?on)/i;
// A bonus or the like named after the amount, unless added to it ("$95k + bonus", "incl. bonus").
const OTHER_NAMED_AFTER =
  /^(?:(?!\+|\bplus\b|\bincl|\binc\b|\bexcl|\band\b)[^\n]){0,30}?\b(bonus(es)?|incentives?|allowances?|referrals?|vouchers?|commissions?|packaging|sacrifice|rebates?|discounts?|subsid\w*|reimburse\w*|vaccinations?|gift cards?)\b/i;

// How a card shows pay: "$78k–$85k", "Up to $120k", "From $90k", "$40/hr", "$32.50–$36/hr", "$650/day".
export function payLabel(pay: Pay | null): string | null {
  if (!pay || (pay.min === undefined && pay.max === undefined)) return null;
  const suffix = pay.unit === "hour" ? "/hr" : pay.unit === "day" ? "/day" : "";
  const [low, high] = [pay.min, pay.max].map((value) => {
    if (value === undefined) return null;
    if (pay.unit === "year") return `$${Math.round(value / 1_000)}k`;
    const cents = Math.round(value * 100) / 100;
    return `$${Number.isInteger(cents) ? cents : cents.toFixed(2)}`;
  });
  if (!low) return `Up to ${high}${suffix}`;
  if (!high) return `From ${low}${suffix}`;
  return low === high ? `${low}${suffix}` : `${low}–${high}${suffix}`;
}
