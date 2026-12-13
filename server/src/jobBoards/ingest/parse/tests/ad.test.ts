import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanAd, htmlToText, jobDescription, MAX_AD_CHARS, MIN_AD_CHARS, paragraphKey, repeatedParagraphs } from "../ad.js";
import { readFileSync } from "node:fs";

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

// A paragraph of about 120 characters about the subject.
const para = (subject: string) => `${subject}: ${"this sentence is here to make the paragraph long enough to count. ".repeat(2).trim()}`;
const plain = (...lines: string[]) => ({ descriptionPlain: lines.join("\n") });

describe("cleanAd on real ads", () => {
  for (const { board } of ADS)
    it(`keeps a ${board} ad within the limit`, () => {
      const text = ad(board);
      assert.ok(text.length >= MIN_AD_CHARS && text.length <= MAX_AD_CHARS, `${text.length}`);
    });
});

describe("cleanAd", () => {
  it("removes paragraphs the company repeats in other ads", () => {
    const repeated = new Set([paragraphKey(para("Our mission"))]);
    const raw = plain("About the role", para("Our mission"), para("Duties"), "About you", para("Needs"), para("More needs"));
    assert.equal(cleanAd(raw, repeated), ["About the role", para("Duties"), "About you", para("Needs"), para("More needs")].join("\n"));
  });

  it("keeps the repeated paragraphs when the ad without them is under 300 characters", () => {
    const repeated = new Set([paragraphKey(para("Template duties")), paragraphKey(para("Template needs"))]);
    const raw = plain(para("Intro"), para("Template duties"), para("Template needs"));
    assert.equal(cleanAd(raw, repeated), [para("Intro"), para("Template duties"), para("Template needs")].join("\n"));
  });

  it("is null when the ad is under 300 characters: the job has no ad", () => {
    assert.equal(cleanAd(plain("About the role", para("Duties"))), null);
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

  it("reads a Lever ad's description, lists and closing section", () => {
    const raw = {
      descriptionPlain: para("Company"),
      lists: [{ text: "What you'll do", content: `<li>${para("Duty")}</li>` }],
      additionalPlain: para("Closing"),
    };
    assert.equal(cleanAd(raw), [para("Company"), "What you'll do", `- ${para("Duty")}`, para("Closing")].join("\n"));
  });
});

function companyAd(own: string) {
  return plain(para("Mission"), para(own));
}

describe("repeatedParagraphs", () => {
  it("finds the paragraphs in 3 or more of a company's ads, not counting an ad listed twice", () => {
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
