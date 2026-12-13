import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cleanAd,
  headingSide,
  htmlToText,
  jobDescription,
  MAX_AD_CHARS,
  MIN_AD_CHARS,
  paragraphKey,
  repeatedParagraphs,
  saysApplicationsClosed,
} from "../ad.js";
import { readFileSync } from "node:fs";
import { DAY_MS } from "../../../../shared/utils.js";

describe("jobDescription", () => {
  it("prefers the plain text description", () => {
    assert.equal(jobDescription({ descriptionPlain: "Build APIs.", descriptionHtml: "<p>ignored</p>" }), "Build APIs.");
  });

  it("decodes Greenhouse's escaped HTML before removing tags", () => {
    assert.equal(
      jobDescription({ content: "&lt;p&gt;Ship &amp;amp; scale&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Node.js&lt;/li&gt;&lt;/ul&gt;" }),
      "Ship & scale\n- Node.js",
    );
  });

  it("adds Lever's requirement lists", () => {
    assert.equal(
      jobDescription({
        descriptionPlain: "About the role.",
        lists: [{ text: "Requirements", content: "<li>5 years TypeScript</li><li>AWS</li>" }],
      }),
      "About the role.\nRequirements\n- 5 years TypeScript\n- AWS",
    );
  });

  it("adds Lever's closing section after the lists", () => {
    assert.equal(
      jobDescription({
        descriptionPlain: "About the role.",
        lists: [{ text: "Requirements", content: "<li>AWS</li>" }],
        additionalPlain: "Must hold Australian working rights.",
      }),
      "About the role.\nRequirements\n- AWS\nMust hold Australian working rights.",
    );
  });

  it("is empty when the board's listing has no description", () => {
    assert.equal(jobDescription({ title: "Engineer", externalPath: "/job/1" }), "");
    assert.equal(jobDescription(null), "");
  });

  it("cuts long descriptions at a word", () => {
    const text = jobDescription({ descriptionPlain: "word ".repeat(100) }, 52);
    assert.ok(text.length <= 53);
    assert.ok(text.endsWith("word…"));
  });
});

describe("htmlToText", () => {
  it("drops scripts and styles and keeps line breaks", () => {
    assert.equal(htmlToText("<style>p{}</style><p>One</p><p>Two<br>Three&nbsp;&#8211; four</p>"), "One\nTwo\nThree – four");
  });

  it("decodes typographic entities, even when Greenhouse escaped them twice", () => {
    assert.equal(
      jobDescription({
        content: "&lt;p&gt;$133,488 &amp;mdash; $183,546 AUD. Display&amp;rsquo;s &amp;ldquo;care&amp;rdquo;&amp;hellip;&lt;/p&gt;",
      }),
      "$133,488 \u2014 $183,546 AUD. Display\u2019s \u201ccare\u201d\u2026",
    );
  });
});

describe("htmlToText on hostile HTML", () => {
  it("reads a 10 MB malformed description quickly, from its first 200 KB", () => {
    for (const unit of ["<", "<li", "<script>", "<style x>", "<div>", "<ul><li>", "<p>", "<b>", "<table><tr><td>"]) {
      const started = performance.now();
      htmlToText(unit.repeat(10_000_000 / unit.length));
      assert.ok(performance.now() - started < 2_000, `took ${performance.now() - started}ms for ${unit}...`);
    }
    assert.equal(htmlToText(`${"x ".repeat(150_000)}end`).endsWith("end"), false);
  });

  it("drops scripts and styles, and an unclosed one runs to the end, as in a browser", () => {
    assert.equal(htmlToText("A<script>x()</script>B<STYLE>p{}</style>C"), "A B C");
    assert.equal(htmlToText("<script>x</script>A<script>B"), "A");
  });

  it("still strips tags and keeps entity names that aren't entities", () => {
    assert.equal(htmlToText('<p class="x">Hi <b>there</b></p><ul><li>One</li></ul>'), "Hi there\n- One");
    assert.equal(htmlToText("&constructor; &__proto__; &amp;"), "&constructor; &__proto__; &");
  });
});

describe("entities", () => {
  it("reads NUL and lone surrogates as the replacement character, which Postgres can store", () => {
    assert.equal(htmlToText("a&#0;b&#xD800;c&#56320;d&#x1F600;e&#38;"), "a\ufffdb\ufffdc\ufffdd\u{1f600}e&");
  });
});

// Real ads as their boards sent them, one each from Workday, JobAdder, Greenhouse and BambooHR.
const ADS = JSON.parse(readFileSync(new URL("./fixtures/ads.json", import.meta.url), "utf8")) as {
  board: string;
  title: string;
  raw: unknown;
}[];
const ad = (board: string) => cleanAd(ADS.find((a) => a.board === board)!.raw) ?? "";

// True when every part appears in the text, in the order given.
function inOrder(text: string, parts: string[]): boolean {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

// A paragraph of about 120 characters about the subject.
const para = (subject: string) => `${subject}: ${"this sentence is here to make the paragraph long enough to count. ".repeat(2).trim()}`;
const plain = (...lines: string[]) => ({ descriptionPlain: lines.join("\n") });

describe("cleanAd on real ads", () => {
  for (const { board } of ADS)
    it(`keeps a ${board} ad's vital parts, within the limit`, () => {
      const text = ad(board);
      assert.ok(text.length >= MIN_AD_CHARS && text.length <= MAX_AD_CHARS, `${text.length}`);
    });

  it("keeps a Workday ad's duties and its requirements, in order, without the employer's pitch", () => {
    const text = ad("workday");
    assert.ok(
      inOrder(text, [
        "Assess residents and develop, implement and review individual care plans",
        "What’s required:",
        "Current registration as a Registered Nurse with AHPRA",
        "NDIS Worker Screening Check clearance",
      ]),
      text,
    );
    assert.doesNotMatch(text, /Why Anglicare Sydney|Application Close Date/);
  });

  it("keeps a Greenhouse ad's work and what they want brought, without who they are, perks or the diversity statement", () => {
    const text = ad("greenhouse");
    assert.ok(inOrder(text, ["WHAT YOU'LL DO", "WHAT YOU'LL BRING", "You will bring:"]), text);
    assert.doesNotMatch(text, /WHO WE ARE|DIVERSITY STATEMENT|barista|Gym membership/);
  });

  it("keeps a BambooHR ad's opportunity and requirements, without why to join or how to apply", () => {
    const text = ad("bamboohr");
    // Its "About You" heading goes: the next line, "To be successful in this role, you will have:", is a heading too.
    assert.ok(inOrder(text, ["About the Opportunity", "To be successful in this role", "Certificate III in Veterinary Nursing"]), text);
    assert.doesNotMatch(text, /Why Join Apiam|Apply Now|cover letter/);
  });

  it("keeps a JobAdder ad's duties and what it takes to succeed", () => {
    const text = ad("jobadder");
    assert.ok(inOrder(text, ["Job Duties:", "Electrical fault finding", "How can I be successful for either role?"]), text);
    assert.doesNotMatch(text, /Hit "Apply"|resume3@/);
  });
});

describe("cleanAd", () => {
  it("keeps the sections about the role, its responsibilities, requirements, qualifications, skills, experience and the applicant", () => {
    const sections = ["About the role", "Responsibilities", "Requirements", "Qualifications", "Skills", "Experience", "About you"];
    const text = cleanAd(plain(...sections.flatMap((heading) => [heading, para(heading)])));
    assert.ok(text);
    for (const heading of sections) assert.ok(text.includes(`${heading}\n${para(heading)}`), heading);
  });

  it("removes the sections about the company, benefits, perks, values, culture, equal opportunity and how to apply", () => {
    const boilerplate = ["About us", "Benefits", "Perks", "Our values", "Our culture", "Equal opportunity", "How to apply"];
    const text = cleanAd(
      plain(
        "About the role",
        para("Duties"),
        "Requirements",
        para("Needs"),
        para("More needs"),
        ...boilerplate.flatMap((heading) => [heading, para(heading)]),
      ),
    );
    assert.ok(text);
    for (const heading of boilerplate) assert.ok(!text.includes(para(heading)), heading);
    assert.equal(text, ["About the role", para("Duties"), "Requirements", para("Needs"), para("More needs")].join("\n"));
  });

  it("removes equal opportunity, salary packaging and how-to-apply sentences wherever they are", () => {
    const text = cleanAd(
      plain(
        "Responsibilities",
        para("Duties"),
        "We are an equal opportunity employer and welcome everyone.",
        "Access to salary packaging of up to $15,900 a year.",
        para("More duties"),
        "Requirements",
        para("Needs"),
        "Click apply now to submit your application.",
      ),
    );
    assert.equal(text, ["Responsibilities", para("Duties"), para("More duties"), "Requirements", para("Needs")].join("\n"));
  });

  it("removes paragraphs the company repeats in other ads", () => {
    const repeated = new Set([paragraphKey(para("Our mission"))]);
    const raw = plain("About the role", para("Our mission"), para("Duties"), "About you", para("Needs"), para("More needs"));
    assert.equal(cleanAd(raw, repeated), ["About the role", para("Duties"), "About you", para("Needs"), para("More needs")].join("\n"));
  });

  it("under 300 characters of vital parts, keeps the whole ad without boilerplate or repeated paragraphs", () => {
    const repeated = new Set([paragraphKey(para("Same everywhere"))]);
    // Unheaded paragraphs: none of it is a vital section.
    const raw = plain(para("Intro"), para("Work"), para("Shifts"), para("Same everywhere"), "Benefits", para("Free lunch"));
    assert.equal(cleanAd(raw, repeated), [para("Intro"), para("Work"), para("Shifts")].join("\n"));
  });

  it("keeps the repeated paragraphs when the ad without them is under 300 characters", () => {
    const repeated = new Set([paragraphKey(para("Template duties")), paragraphKey(para("Template needs"))]);
    const raw = plain(para("Intro"), para("Template duties"), para("Template needs"), "How to apply", para("Send a CV"));
    assert.equal(cleanAd(raw, repeated), [para("Intro"), para("Template duties"), para("Template needs")].join("\n"));
  });

  it("is null when the ad without boilerplate is still under 300 characters: the job has no ad", () => {
    assert.equal(cleanAd(plain("About the role", para("Duties"), "About us", para("Us"), para("More of us"))), null);
    assert.equal(cleanAd(plain("Barista wanted.")), null);
    assert.equal(cleanAd({}), null);
    assert.equal(cleanAd(null), null);
  });

  it("keeps an ad of exactly 300 characters and drops one of 299", () => {
    assert.equal(cleanAd(plain("x".repeat(MIN_AD_CHARS)))?.length, MIN_AD_CHARS);
    assert.equal(cleanAd(plain("x".repeat(MIN_AD_CHARS - 1))), null);
  });

  it("cuts a long ad at its last whole line within 6,000 characters", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `${i}: ${"word ".repeat(10).trim()}`);
    const text = cleanAd(plain("Responsibilities", ...lines))!;
    assert.ok(text.length <= MAX_AD_CHARS, `${text.length}`);
    assert.ok(text.endsWith("\n…"));
    const kept = text.split("\n").slice(1, -1);
    assert.deepEqual(kept, lines.slice(0, kept.length));
  });

  it("drops a heading left with nothing under it", () => {
    const text = cleanAd(plain("About the role", "Responsibilities", para("Duties"), para("More"), para("And more")));
    assert.equal(text, ["Responsibilities", para("Duties"), para("More"), para("And more")].join("\n"));
  });

  it("reads a Lever ad's lists as their own sections, a list with an unknown heading as the job's", () => {
    const raw = {
      descriptionPlain: `Who we are\n${para("Company")}`,
      lists: [
        { text: "What you'll do", content: `<li>${para("Duty")}</li>` },
        { text: "Tools", content: `<li>${para("Tool")}</li>` },
        { text: "Benefits", content: `<li>${para("Perk")}</li>` },
      ],
      additionalPlain: "We are an equal opportunity employer.",
    };
    assert.equal(cleanAd(raw), ["What you'll do", `- ${para("Duty")}`, "Tools", `- ${para("Tool")}`].join("\n"));
  });
});

function companyAd(own: string) {
  return plain("About us", para("Mission"), "The role", para(own));
}

describe("repeatedParagraphs", () => {
  it("finds the paragraphs in 3 or more of a company's ads, not counting an ad listed twice or headings", () => {
    const twice = repeatedParagraphs([companyAd("A"), companyAd("B"), companyAd("B")]);
    assert.equal(twice.size, 0);
    const three = repeatedParagraphs([companyAd("A"), companyAd("B"), companyAd("C")]);
    assert.deepEqual([...three], [paragraphKey(para("Mission"))]);
  });

  it("compares paragraphs by their words, whatever their case or punctuation", () => {
    const found = repeatedParagraphs([plain("Join our team!"), plain("join our team"), plain("JOIN OUR TEAM.")]);
    assert.deepEqual([...found], ["join our team"]);
  });
});

describe("headingSide", () => {
  it("reads common headings for what the job involves and requires", () => {
    for (const heading of ["About the role", "Key Responsibilities:", "What you'll do", "Your day", "Tech stack", "The team"])
      assert.equal(headingSide(heading), "involves", heading);
    for (const heading of [
      "Requirements",
      "About you",
      "Essential",
      "Desirable:",
      "Qualifications",
      "Skills and experience",
      "What you’ll need",
      "Who you are",
      "Eligibility",
    ])
      assert.equal(headingSide(heading), "requires", heading);
    for (const heading of ["About Us", "Benefits", "How to apply", "Why join us?", "Equal Opportunity Employer", "Our values"])
      assert.equal(headingSide(heading), "boilerplate", heading);
  });

  it("never reads a sentence or a list item as a heading", () => {
    assert.equal(headingSide("About the role we are hiring for this year."), null);
    assert.equal(headingSide("- Requirements"), null);
  });
});

const html = (text: string) => ({ content: `&lt;p&gt;${text}&lt;/p&gt;` }); // Greenhouse, escaped once more

describe("saysApplicationsClosed", () => {
  it("finds an ad that says applications are closed or the role is filled", () => {
    assert.equal(
      saysApplicationsClosed(html("Please note, our formal applications for Graduate opportunities are currently closed.")),
      true,
    );
    assert.equal(saysApplicationsClosed({ descriptionPlain: "This position has been filled. Thanks to all who applied." }), true);
    assert.equal(saysApplicationsClosed({ description: "<p>We are no longer accepting applications.</p>" }), true);
  });

  it("keeps open ads that mention filling or not accepting something else", () => {
    assert.equal(saysApplicationsClosed(html("Applications will be evaluated until the position has been filled.")), false);
    assert.equal(
      saysApplicationsClosed({
        descriptionPlain:
          "This job posting represents an open, active vacancy. We are not currently accepting applications from third party application services.",
      }),
      false,
    );
    assert.equal(
      saysApplicationsClosed({ descriptionPlain: "Applications close 15 December. Applications are reviewed as they arrive." }),
      false,
    );
    assert.equal(saysApplicationsClosed(null), false);
  });
});

const plainAd = (text: string) => ({ descriptionPlain: text });

describe("saysApplicationsClosed with a closing date", () => {
  const yesterday = new Date(Date.now() - DAY_MS).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });

  for (const text of [
    "Applications close on Monday 12 October 2026. Please note that applicants will be expected to be available.",
    "Applications close: 30th November 2026",
    "Applications Close: 20 Nov 2026 or prior if ideal candidate selected",
    "Applications close: 28/09/2026, or prior if ideal candidate selected.",
    "Closing Date: Sunday 11:59pm, 29th November 2026",
    "Closing date: 11.59pm, 14 June 2026 (Sunday)",
    "We respond to all applicants who apply by the closing date.\nCLOSING DATE: 30 November 2026.",
    "Applications close end of day Friday 27th November, 2026.",
    "Applications close November 25, 2026.",
  ]) {
    it(`finds the passed date in "${text.slice(0, 60)}"`, () => assert.equal(saysApplicationsClosed(plainAd(text)), true));
  }

  for (const text of [
    `Applications close Monday ${yesterday}.`,
    "Applications close: 14 December 2999",
    "Applications close 15 December. Applications are reviewed as they arrive.",
    "Closing date: 31/02/2026",
    "Our team closes deals worth 12 November 2026 dollars.",
  ]) {
    it(`keeps "${text.slice(0, 60)}" open`, () => assert.equal(saysApplicationsClosed(plainAd(text)), false));
  }
});
