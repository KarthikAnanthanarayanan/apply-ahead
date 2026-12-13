import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobFacts, payLabel, readJobFacts, readPay, titleSeniority } from "../facts.js";

// Ads written the way each industry's boards write them, as Lever (plain text) or Greenhouse (HTML) send them.
const plain = (text: string) => ({ descriptionPlain: text });
const html = (text: string) => ({ content: text });

const TECH_GRADUATE = plain(`About the role
Join our 2027 graduate program and rotate through three engineering teams.
What you'll do
- Build and test services in TypeScript and Go
- Work with a senior engineer on code reviews
What we're looking for
- You must have graduated in 2025 or 2026 with a degree in Computer Science or a related field
- Applicants must be Australian citizens or permanent residents
- Experience with Python or Java (desirable)
We are an equal opportunity employer and consider all applicants without regard to race, national origin or citizenship status.`);

const TECH_INTERNSHIP = plain(`Our internship is open to undergraduate students in their penultimate year of study.
What you'll do
- Ship a feature end to end with your team
Requirements
- Currently enrolled in a Bachelor of Computer Science or Software Engineering
- A driver's licence is a bonus`);

const NURSING = plain(`About the role
As a Registered Nurse on our medical ward you'll deliver patient-centred care.
Key responsibilities
- Assess, plan and evaluate care for your patients
- Maintain a valid driver's licence for community visits
About you
- Current AHPRA registration as a Registered Nurse (Division 1)
- 2+ years of post-registration experience in acute care
- A current Working with Children Check, or willingness to obtain one prior to commencement
- National Police Check (we will arrange this for you)`);

const GRADUATE_NURSING = plain(`Our Transition to Practice program is for newly registered nurses.
Eligibility
- To be eligible you must have graduated within the last two years
- Be registered with the Nursing and Midwifery Board of Australia, or eligible for registration before commencement`);

const ACCOUNTING_GRADUATE = plain(`Graduate Accountant
About the role
Prepare financial statements and tax returns for small business clients.
About you
- In your final year, or have recently completed a degree in Accounting or Commerce
- An intention to undertake CA or CPA studies
- Strong Excel skills`);

const ACCOUNTING_SENIOR = html(`<h3>The role</h3><p>Lead month-end close for our APAC entities.</p>
<h3>Requirements</h3><ul>
<li>CA or CPA qualified</li>
<li>At least 6 years of experience in a similar role</li>
<li>Experience tracking CPA, CTR and ROAS for paid campaigns is a plus</li></ul>`);

const GOVERNMENT = plain(`APS 5 Policy Officer
The role
You'll draft briefs for the Minister and coordinate across teams.
Eligibility
- To be eligible for employment with the department, applicants must be an Australian citizen.
- The successful applicant must be able to obtain and maintain a Baseline security clearance.
Desirable
- A Bachelor degree in public policy
- Experience with Cabinet processes is mandatory for this role`);

const HOSPITALITY = plain(`Requirements
- A current Responsible Service of Alcohol (RSA) certificate
- Australian Citizenship, Permanent Residency or full Australian working rights
- No experience required, full training provided`);

const LEGAL = plain(`What you'll need
- Admitted as a solicitor in NSW, holding a current practising certificate
- 3+ years' post-admission experience in commercial litigation`);

describe("jobFacts", () => {
  it("reads a tech graduate program from its window, and no citizenship or residency, which no longer counts", () => {
    assert.deepEqual(jobFacts("Graduate Software Engineer", TECH_GRADUATE), {
      level: "entry",
      stage: "graduate",
    });
  });

  it("reads an internship from its penultimate year", () => {
    assert.deepEqual(jobFacts("Software Engineering Intern", TECH_INTERNSHIP), {
      level: "entry",
      stage: "internship",
    });
  });

  it("reads a nurse's level from the post-registration years asked", () => {
    assert.deepEqual(jobFacts("Registered Nurse - Medical Ward", NURSING), { level: "mid" });
  });

  it("reads a graduate nurse from its window", () => {
    assert.deepEqual(jobFacts("Transition to Practice Registered Nurse", GRADUATE_NURSING), {
      level: "entry",
      stage: "graduate",
    });
  });

  it("reads an accounting graduate from its final-year-or-recent window", () => {
    assert.deepEqual(jobFacts("Graduate Accountant", ACCOUNTING_GRADUATE), {
      level: "entry",
      stage: "graduate",
    });
  });

  it("reads a senior accountant's level from the years asked", () => {
    assert.deepEqual(jobFacts("Financial Controller", ACCOUNTING_SENIOR), { level: "senior" });
  });

  it("reads a government role's APS level, and a must under a desirable heading", () => {
    assert.deepEqual(jobFacts("APS 5 Policy Officer", GOVERNMENT), { level: "mid" });
  });

  it("reads no experience required as entry level", () => {
    assert.deepEqual(jobFacts("Bartender", HOSPITALITY), { level: "entry" });
  });

  it("reads post-admission years as experience", () => {
    assert.deepEqual(jobFacts("Lawyer", LEGAL), { level: "mid" });
  });

  it("reads nothing from a job without a description", () => {
    assert.deepEqual(jobFacts("Software Engineer", { key_skills: ["React"] }), {});
  });
});

describe("jobFacts stage from the job type", () => {
  it("gives a job its type's stage when its title names none, at entry level", () => {
    assert.deepEqual(jobFacts("Software Engineer", {}, "internship"), { level: "entry", stage: "internship" });
    assert.deepEqual(jobFacts("Cadet Surveyor", {}, "cadetship"), { level: "entry", stage: "internship" });
    assert.deepEqual(jobFacts("Analyst", {}, "graduate"), { level: "entry", stage: "graduate" });
    assert.deepEqual(jobFacts("Analyst", {}, "full_time"), {});
  });
});

const LEVEL_FACTS = {
  intern: { level: "entry", stage: "internship" },
  graduate: { level: "entry", stage: "graduate" },
  entry: { level: "entry" },
  mid: { level: "mid" },
  senior: { level: "senior" },
  lead: { level: "senior", leads: "lead" },
  exec: { level: "senior", leads: "exec" },
} as const;

function years(n: number) {
  return plain(`Requirements\n- You must have at least ${n} years of experience in a similar role`);
}

describe("jobFacts seniority from title words", () => {
  const noExperience = plain(`About you\n- No experience necessary, full training provided`);

  for (const [title, ad, level, why] of [
    ["Marketing Manager", {}, "mid", "a manager with no level word is at least one level above entry"],
    ["Marketing Manager", years(6), "senior", "the years the ad asks for raise it"],
    ["Marketing Manager", years(1), "entry", "the ad states a lower level"],
    ["Assistant Store Manager", {}, "mid", "an assistant manager with no years asked is junior to mid"],
    ["Assistant Store Manager", noExperience, "entry", "the ad states a lower level"],
    ["Senior Software Engineer", years(3), "mid", "the ad states a lower level"],
    ["Senior Software Engineer", years(8), "senior", "the title's level"],
    ["Leading Hand Electrician", {}, "senior", "the title's level"],
    ["Team Leader", years(6), "lead", "years asked go no higher than senior, so they don't lower a lead"],
    ["Head of Engineering", years(5), "exec", "nor an executive"],
    ["Warehouse Supervisor", noExperience, "entry", "the ad states a lower level"],
    ["Graduate Recruitment Manager", {}, "mid", "a manager, not a graduate job"],
    ["Junior Developer", years(5), "entry", "an entry title stays entry"],
    ["Apprentice Electrician", {}, "entry", "the title's level"],
    [
      "Drainage Engineer",
      plain("This position would likely suit an engineer with 3 - 7 years’ post-graduate experience."),
      "mid",
      "years it would suit",
    ],
    [
      "Civil Design Engineer",
      plain("Qualifications\n- Ideally, you will have a minimum of 5+ years’ experience as a civil engineer"),
      "senior",
      "years only wished for still pitch it",
    ],
    [
      "IT Operations Analyst",
      plain("What we're looking for\n- 2+ years in an IT Support, Helpdesk or IT Operations role"),
      "mid",
      "years in a role",
    ],
    [
      "Mechanical Engineer",
      plain("Requirements\n- Minimum one year of experience with building management systems"),
      "entry",
      "one year asked",
    ],
    [
      "Civil Engineer",
      plain("With our 15 years of experience in the region, we're seeking a civil engineer to join us."),
      null,
      "the employer's own years",
    ],
    ["Site Engineer", plain("Requirements\n- Working towards 3 years of experience on civil sites"), null, "years they're still gaining"],
  ] as const) {
    it(`reads "${title}" as ${level ?? "no level"}: ${why}`, () =>
      assert.deepEqual(jobFacts(title, ad), level ? { ...LEVEL_FACTS[level] } : {}));
  }
});

describe("titleSeniority", () => {
  for (const [title, level] of [
    ["Senior Data Engineer", "senior"],
    ["Leading Hand Carpenter", "senior"],
    ["Staff Software Engineer", "senior"],
    ["Principal Consultant", "lead"],
    ["Nurse Unit Manager", "lead"],
    ["Head of Engineering", "exec"],
    ["Art Director", "lead"],
    ["2027 Graduate Program - Engineering", "graduate"],
    ["Summer Vacation Program", "intern"],
    ["Junior Accountant", "entry"],
    ["Apprentice Electrician", "entry"],
    ["APS 3 Service Officer", "entry"],
    ["EL1 Assistant Director", "lead"],
    ["Executive Assistant", null],
    ["Assistant Store Manager", null],
    ["Graduate Recruitment Manager", null],
    ["Lead Generation Specialist", null],
    ["Software Engineer", null],
    ["Software Engineer - Mid Level", "mid"],
    ["Intermediate Accountant", "mid"],
    ["Experienced Waitstaff & Bartenders", "mid"],
    ["Network Engineer II", "mid"],
    ["Teacher in Charge, Biology", "lead"],
  ] as const) {
    it(`reads "${title}" as ${level ?? "no level"}`, () => assert.equal(titleSeniority(title), level));
  }
});

// Real Australian job titles: internships and graduate programs, and look-alikes that are neither.
describe("titleSeniority: student stages in real titles", () => {
  for (const [title, level] of [
    ["Software Engineering Intern", "intern"],
    ["Software Developer Internship | Application Development", "intern"],
    ["Summer 2027 Internship - Hydrocarbons", "intern"],
    ["Vacation Program - Canberra", "intern"],
    ["2026/27 Summer Vacationer Program - Engineering", "intern"],
    ["Summer Clerk 2027 - Corporate", "intern"],
    ["Winter Clerkship Program 2027", "intern"],
    ["Winter Clerk - Banking & Finance", "intern"],
    ["Civil Cadet", "intern"],
    ["Cadetship | Civil Construction", "intern"],
    ["Student Placement", "intern"],
    ["Student Placement Program", "intern"],
    ["Industry Placement - Data Analytics", "intern"],
    ["Work Integrated Learning Student - Software", "intern"],
    ["WIL Student - Environmental Science", "intern"],
    ["2027 DXC Technology Graduate Program Australia", "graduate"],
    ["Graduate Program - Commercial Graduate", "graduate"],
    ["2027 Graduate Intake - Software Engineering", "graduate"],
    ["Grad Program 2027 - Technology", "graduate"],
    ["Fieldwork Placement Coordinator - Community Services", null],
    ["Advisor Employability and Work Integrated Learning (WIL)", null],
    ["Placement Support Consultant", null],
    ["Interim Placement Opportunities", null],
    ["Territory Manager - Joint Replacement", null],
    ["Patient Services Clerk", null],
    ["Graduate Program Coordinator", null],
    ["Senior Placement Coordinator", "senior"],
  ] as const) {
    it(`reads "${title}" as ${level ?? "no level"}`, () => assert.equal(titleSeniority(title), level));
  }
});

describe("readJobFacts", () => {
  it("keeps what it knows and drops what it doesn't, credentials and a citizenship saved before they stopped counting included", () => {
    assert.deepEqual(
      readJobFacts({
        level: "senior",
        leads: "boss",
        credentials: ["ahpra"],
        graduation: { from: "soon" },
        citizenship: "citizen",
      }),
      { level: "senior" },
    );
  });

  it("reads missing or broken facts as none", () => {
    assert.deepEqual(readJobFacts(null), {});
    assert.deepEqual(readJobFacts("facts"), {});
  });
});

const label = (text: string) => payLabel(readPay(text));

// Lines in the shapes Australian ads use, and what a card shows for each. null: no pay.
const PAY: [string, string | null][] = [
  // Annual ranges and single figures
  ["- $95,000 - $105,000 + Superannuation.", "$95k–$105k"],
  ["- Competitive salary $132,533 to $187,198 p.a. (Academic Level B/C) + 17% superannuation", "$133k–$187k"],
  ["- Full-time equivalent base salary will be in the range $120,317 to $134,893 + 17% super (HEW Level 8).", "$120k–$135k"],
  ["Expected Salary - $80K/yr - $130K/yr", "$80k–$130k"],
  ["- Annual Base Salary Range - AUD $75,000 - $95,000 plus superannuation and applicable benefits.", "$75k–$95k"],
  ["The annual salary range for this position is AUD 180,000 to 190,000 + superannuation plus performance bonus.", "$180k–$190k"],
  ["Compensation Range: $180,000 to $215,000 AUD base plus bonus and equity.", "$180k–$215k"],
  ["- Base Salary $132,533 - $157,381 (level B) plus 17% Superannuation", "$133k–$157k"],
  ["Salary: $78k-$85k + super", "$78k–$85k"],
  ["Package: $78-85k plus super", "$78k–$85k"],
  ["Salary between $80,000 and $90,000 depending on experience", "$80k–$90k"],
  ["APS 5 ($98,000 - $105,000) plus 15.4% super", "$98k–$105k"],
  ["- 💸 $73K base salary + $42K OTE Commissions (uncapped) + Super", "$73k"],
  ["- OTE $90,000 (Base + Super + Monthly + Annual Bonus + Profit bonus)", "$90k"],
  ["Salary: $110,000 package", "$110k"],
  ["$95,000 + bonus", "$95k"],
  ["$120k package incl. bonus", "$120k"],
  // Up to and from
  ["Salary up to $120,000 plus super", "Up to $120k"],
  ["- Salary from $110,000 – $130,000+ plus superannuation, based on experience.", "$110k–$130k"],
  ["Salary: From $91,365.95 + 12% superannuation", "From $91k"],
  ["Salary: From $108, 795.03 + 12% superannuation", "From $109k"],
  ["- Competitive salary at Academic Level B (from $ 119,915 p.a plus 17% superannuation)", "From $120k"],
  ["- Big Pay, Bigger Growth – circa $170,000+ total remuneration , competitive rates", "From $170k"],
  ["Earn up to $185k base", "Up to $185k"],
  ["The minimum salary for a Senior Associate in this role is AUD 89,000 including superannuation.", "From $89k"],
  // Alternative bands on one line make one range
  ["Salary: Level B: $129,019 - $153,204 p.a. (pro rata) or Level C: $158,040 - $182,228 p.a. (pro rata) plus 17% super", "$129k–$182k"],
  ["Salary: Level D - $183,859 - $202,556 or Level E - $236,824 p.a. plus 17% superannuation", "$184k–$237k"],
  ["- Salary Academic Level B ($119,915 - $142,402) / Level C ($146,897 - $169,387) + 17% Superannuation", "$120k–$169k"],
  [
    "Salary: OT/SW Grade 4 ($107,260 - $122,548 per annum pro rata); RPN Grade 4 NP75 - NP77 ($121,274 - $130,603 per annum pro rata)",
    "$107k–$131k",
  ],
  ["Typically $29 to $34 an hour plus super for temp work, or around $55,000 to $65,000 plus super for permanent roles", "$29–$34/hr"],
  ["Starting pay is $125k, up to $145k for the right applicant.", "$125k–$145k"],
  ["The on-target earnings (OTE) range for this position is $180k−$230k AUD (OTE) 70/30 plus benefits.", "$180k–$230k"],
  ["- Starting from approximately $30 per hour plus shift penalties, overtime and super", "From $30/hr"],
  // Hourly
  ["- Remuneration : $59.66 per hour + Super + NFP Salary Packaging", "$59.66/hr"],
  ["- Part Time Hourly Rate: $33.33 per hour", "$33.33/hr"],
  ["Monday - Friday: $34.96 per hour", "$34.96/hr"],
  ["- Competitive Pay : $33 - $47 per hour + super, rewarding the important role you play every day.", "$33–$47/hr"],
  ["Early Starts | Outdoor Work | Team Environment | $40.01 per hour", "$40.01/hr"],
  ["Casual Educator | $38.71 – $47.68 per hour | Torquay, VIC", "$38.71–$47.68/hr"],
  ["- Remuneration : $45.29 - $57.06 + Super + Not for Profit Salary Packaging", "$45.29–$57.06/hr"],
  ["- Remuneration: $30.05 p/hr ($37.56 p/hr casual) + Super", "$30.05/hr"],
  ["Salary: $69.29 + super + Enterprise Agreement entitlements", "$69.29/hr"],
  ["- Industrial Acid/ Chemical -Resistant Tiler : $65 PH + 15% night shift loading", "$65/hr"],
  ["- Pay rate of $38.36 per hour + penalties for overtime", "$38.36/hr"],
  ["$40/hr + super", "$40/hr"],
  ["Hourly rate $36 - $42", "$36–$42/hr"],
  ["$40hr - $43hr + Super (Based on Experience)", "$40–$43/hr"],
  ["- $55+ per hour plus penalties", "From $55/hr"],
  ["A salary package of up to $110k dependent on experience", "Up to $110k"],
  ["Salary: $ 34.4158 to $ 40.5763 per hr (based on qualification and experience hours) + Super", "$34.42–$40.58/hr"],
  // Daily
  ["Day rate: $650 + super", "$650/day"],
  ["$650 per day, 6 month contract", "$650/day"],
  ["$700 day rate plus super", "$700/day"],
  ["Rate: $800 - $900 p/d", "$800–$900/day"],
  // Not pay
  ["- Salary packaging options and tax benefits of up to $15,900 plus additional $2650 in entertainment per year available!", null],
  ["- $13 guaranteed once your first submission is reviewed and approved", null],
  ["- Generating an average annual contract value of approximately $35K per transaction.", null],
  ["g leader with approximately 43,000 employees worldwide and revenue of $16 billion in 2025.", null],
  ["- A USD$500 Home office setup if you're a remote employee.", null],
  ["learning and development allowance of up to AUD 1,000 a year", null],
  ["- Extra pay for split shifts: Earn an additional $21 per day whenever you work a split shift", null],
  ["- Referral Rewards : Earn up to $750 for every successful referral and help us grow our exceptional team.", null],
  ["- $1,500 annual professional development allowance", null],
  ["Passport Discount – Access to a network of gyms across Australia from $15/week", null],
  ["world's largest international underwriting agencies (or MGAs) with US$3.4bn GWP.", null],
  ["goals and provide relevant solutions across commercial lending up to $1.5M", null],
  ["claiming up to $60 a month towards your bill.", null],
  ["We'll give you $295 a year to spend on items or activities that support your wellness", null],
  ["- Up to $35,000 in retention bonuses over 5 years ($15k in the first two years!)", null],
  ["It recently surpassed $200M in annual recurring revenue (ARR)", null],
  ["Field - United States - US: $134,390 - $162,843", null],
  ["- Rewards of up to $20,000 through the Referral Program", null],
  ["Manage a $500,000 annual budget across three sites", null],
  ["Over $100,000 in sales each quarter", null],
  ["Salary sacrifice up to $15,900 tax free", null],
  ["$32.18 + Loadings + Performance Incentives", null],
  ["Base salary NZD $120,000 - $140,000", null],
  ["Salary is determined by various factors. The projected range for this position is $62,000.00 to $141,000.00 (annualized USD).", null],
  ["$1,200 per week", null],
  ["- Proven Performance: Demonstrable history of exceeding annual sales/order intake targets of $40M+ within the sector.", null],
  ["- HECS reduction for eligible candidates – up to $62,000 toward your HECS debt over four years", null],
  ["- Health and wellbeing: Enjoy up to $30 flu vaccination rebate and discounted health insurance options.", null],
  ["Commission: earn up to $50,000 on top of base", null],
];

describe("readPay", () => {
  for (const [text, expected] of PAY) {
    it(`${expected ?? "no pay"}: ${text.slice(0, 70)}`, () => assert.equal(label(text), expected));
  }

  it("takes the first line that states pay, skipping amounts that aren't", () => {
    const ad = [
      "We have revenue of $2 billion.",
      "- Up to $2,000 referral bonus",
      "- $68.94 per hour + super + short-term incentives + retention bonuses",
      "- Salary $90,000",
    ].join("\n");
    assert.deepEqual(readPay(ad), { min: 68.94, max: 68.94, unit: "hour" });
  });

  it("keeps a range's ends apart, and leaves out a range too wide to be one job's pay", () => {
    assert.deepEqual(readPay("Salary $78,000 - $85,000"), { min: 78_000, max: 85_000, unit: "year" });
    assert.equal(readPay("Salary $40,000 - $200,000"), null);
    assert.equal(readPay("Salary $90,000 - $80,000"), null);
  });

  it("leaves out pay beyond believable limits", () => {
    assert.equal(readPay("Salary: $900,000"), null);
    assert.equal(readPay("Pay: $8 per hour"), null);
    assert.equal(readPay("$5,000 per day"), null);
  });
});

describe("payLabel", () => {
  it("shows thousands a year, and dollars (with cents only when there are some) an hour or a day", () => {
    assert.equal(payLabel({ min: 78_000, max: 85_000, unit: "year" }), "$78k–$85k");
    assert.equal(payLabel({ min: 95_400, max: 95_400, unit: "year" }), "$95k");
    assert.equal(payLabel({ max: 120_000, unit: "year" }), "Up to $120k");
    assert.equal(payLabel({ min: 90_000, unit: "year" }), "From $90k");
    assert.equal(payLabel({ min: 40, max: 40, unit: "hour" }), "$40/hr");
    assert.equal(payLabel({ min: 32.5, max: 40, unit: "hour" }), "$32.50–$40/hr");
    assert.equal(payLabel({ min: 650, max: 650, unit: "day" }), "$650/day");
    assert.equal(payLabel({ max: 45, unit: "hour" }), "Up to $45/hr");
    assert.equal(payLabel(null), null);
  });

  it("shows one figure when a range's ends round to the same", () => {
    assert.equal(payLabel({ min: 95_100, max: 95_400, unit: "year" }), "$95k");
  });
});
