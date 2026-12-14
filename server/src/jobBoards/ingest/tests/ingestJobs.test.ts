import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, afterEach, before, describe, it } from "node:test";
import type { AtsJob, JobBoard } from "../../clients/common/types.js";
import { documentText } from "../../../ai/embeddings.js";
import {
  cleanAd,
  fillDescriptions,
  filterJobs,
  htmlToText,
  jobDescription,
  MAX_AD_CHARS,
  MIN_AD_CHARS,
  paragraphKey,
  repeatedParagraphs,
  rowsToSave,
  storedRaw,
  webUrlOrNull,
  type Company,
  type JobRow,
} from "../ingestJobs.js";
import { settings } from "../../../shared/env.js";

const NOW = Date.parse("2026-11-29T00:00:00Z");

function job(overrides: Partial<AtsJob>): AtsJob {
  return {
    boardJobId: "1",
    title: "Registered Nurse",
    city: null,
    state: null,
    country: "Australia",
    applyUrl: "https://jobs.example.com/1",
    raw: {},
    updatedAt: null,
    metadata: { workMode: null, employmentType: null, postedAt: null },
    ...overrides,
  };
}

describe("filterJobs", () => {
  it("saves the job's metadata, keeping a posting date stored earlier when the board no longer gives one, else when first stored", () => {
    const metadata = { workMode: "hybrid" as const, employmentType: "graduate" as const, postedAt: null };
    const rows = filterJobs(
      "company",
      [job({ boardJobId: "1", city: "Sydney", metadata }), job({ boardJobId: "2", city: "Perth", metadata })],
      NOW,
      new Map([["1", { postedAt: "2026-11-20T00:00:00.000Z" }]]) as never,
    );
    assert.deepEqual(
      rows.map((row) => [row.board_job_id, row.work_mode, row.employment_type, row.posted_at]),
      [
        ["1", "hybrid", "graduate", "2026-11-20T00:00:00.000Z"],
        ["2", "hybrid", "graduate", "2026-11-29T00:00:00.000Z"], // no date from the board: dated when first stored
      ],
    );
  });

  it("drops a job outside Australia or with no link to apply through", () => {
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", city: "Sydney" }),
        job({ boardJobId: "2", city: "Auckland", country: null }),
        job({ boardJobId: "3", city: "Perth", applyUrl: null }),
        job({ boardJobId: "4", city: "Hobart", applyUrl: "mailto:jobs@example.com" }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1"],
    );
  });

  it("keeps a stored date over the board's later updated date, so the job doesn't move while it's listed", () => {
    const day = 24 * 60 * 60 * 1000;
    const rows = filterJobs(
      "company",
      [job({ boardJobId: "1", city: "Sydney", updatedAt: new Date(NOW - day).toISOString() })],
      NOW,
      new Map([["1", { postedAt: new Date(NOW - 30 * day).toISOString() }]]) as never,
    );
    assert.deepEqual(
      rows.map((row) => [row.board_job_id, row.posted_at]),
      [["1", new Date(NOW - 30 * day).toISOString()]],
    );
  });

  it("keeps every listed job however old the board dates it", () => {
    const day = 24 * 60 * 60 * 1000;
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", city: "Laverton", updatedAt: new Date(NOW - 20 * day).toISOString() }),
        job({ boardJobId: "2", city: "Laverton", title: "Other", updatedAt: new Date(NOW - 21 * day).toISOString() }),
        job({ boardJobId: "3", city: "Laverton", title: "Ancient", updatedAt: new Date(NOW - 400 * day).toISOString() }),
      ],
      NOW,
    );
    assert.deepEqual(
      rows.map((row) => row.board_job_id),
      ["1", "2", "3"],
    );
    assert.equal(rows[2]!.posted_at, new Date(NOW - 400 * day).toISOString());
  });

  it("keeps the stored description of a job whose listing has none", () => {
    // Workday and BambooHR descriptions are fetched from each job's own page, so the nightly listing mustn't wipe them.
    const rows = filterJobs(
      "company",
      [
        job({ boardJobId: "1", city: "Sydney", raw: { title: "Nurse" } }),
        job({ boardJobId: "2", city: "Perth", raw: { title: "Nurse", description: "<p>fresh</p>" } }),
        job({ boardJobId: "3", city: "Hobart", raw: { title: "Nurse" } }),
      ],
      NOW,
      new Map([
        ["1", { description: "<p>stored</p>" }],
        ["2", { description: "<p>stale</p>" }],
      ]) as never,
    );
    assert.deepEqual(
      rows.map((row) => row.raw_data),
      [{ title: "Nurse", description: "<p>stored</p>" }, { title: "Nurse", description: "<p>fresh</p>" }, { title: "Nurse" }],
    );
  });
});

function twoRows() {
  return filterJobs("company", [job({ boardJobId: "1", city: "Sydney" }), job({ boardJobId: "2", city: "Perth" })], NOW);
}

describe("rowsToSave", () => {
  it("saves new jobs, and skips the ones saved unchanged last time", () => {
    const first = rowsToSave(twoRows(), new Map());
    assert.deepEqual(
      first.map((r) => r.board_job_id),
      ["1", "2"],
    );
    const stored = new Map(first.map((r) => [r.board_job_id, { contentHash: r.content_hash! }]));
    assert.deepEqual(rowsToSave(twoRows(), stored as never), []);
  });

  it("saves a job when anything about it changed", () => {
    const first = rowsToSave(twoRows(), new Map());
    const stored = new Map(first.map((r) => [r.board_job_id, { contentHash: r.content_hash! }]));
    const next = twoRows();
    next[1]!.raw_data = { description: "edited" };
    assert.deepEqual(
      rowsToSave(next, stored as never).map((r) => r.board_job_id),
      ["2"],
    );
  });
});

function rowsOf(n: number) {
  return Array.from({ length: n }, (_, i) => ({ board_job_id: `/job/j${i}`, raw_data: {} }) as unknown as JobRow);
}

describe("fillDescriptions", () => {
  const company = { id: "c1", job_board: "workday", company_board_id: "acme.wd3/careers", name: "Acme" } as Company;
  const realFetch = globalThis.fetch;
  const quiet = [console.log, console.warn];
  const saved = [settings.syncStartIntervalMs, settings.boardRequestRetries];
  before(() => {
    [settings.syncStartIntervalMs, settings.boardRequestRetries] = [0, 0];
    console.log = console.warn = () => {};
  });
  after(() => {
    [settings.syncStartIntervalMs, settings.boardRequestRetries] = saved as [number, number];
    [console.log, console.warn] = quiet;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("stops for the night once a host refuses five in a row, leaving the rest for the next night", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(String(url).split("/").at(-1)!);
      return new Response("", { status: 429 });
    }) as typeof fetch;
    await fillDescriptions(company, "workday", rowsOf(20));
    assert.deepEqual(asked, ["j0", "j1", "j2", "j3", "j4"]);
  });

  it("keeps going past refusals that aren't in a row", async () => {
    const rows = rowsOf(8);
    let n = 0;
    globalThis.fetch = (async () =>
      ++n % 5 === 0
        ? Response.json({ jobPostingInfo: { jobDescription: "<p>Ad</p>" } })
        : new Response("", { status: 503 })) as typeof fetch;
    await fillDescriptions(company, "workday", rows);
    assert.equal(n, 8);
    assert.deepEqual(
      rows.map((r) => r.raw_data.description ?? null),
      [null, null, null, null, "<p>Ad</p>", null, null, null],
    );
  });
});

describe("webUrlOrNull", () => {
  it("keeps http and https links and drops every other kind", () => {
    assert.equal(webUrlOrNull("https://boards.greenhouse.io/acme/jobs/1"), "https://boards.greenhouse.io/acme/jobs/1");
    assert.equal(webUrlOrNull("http://acme.bamboohr.com/careers/1"), "http://acme.bamboohr.com/careers/1");
    for (const url of [
      "javascript:alert(document.cookie)",
      " JavaScript:alert(1)",
      "data:text/html,<script>x</script>",
      "/jobs/1",
      "",
      null,
      5,
    ]) {
      assert.equal(webUrlOrNull(url), null, String(url));
    }
  });
});

// An ad long enough to keep: its duties and requirements, then the company's pitch.
const DRIVER_AD = [
  "What you'll do",
  "Deliver parcels across the inner west on a set run, loading the van each morning and keeping the delivery log up to date.",
  "What you'll need",
  "You must have 2+ years of experience driving a van and be comfortable lifting parcels of up to 20 kg throughout the day.",
  "Experience with a handheld scanner, or a willingness to learn one in your first week, is a plus.",
  "About us",
  "We are a family business that has delivered for local shops for thirty years.",
].join("\n");

describe("storedRaw", () => {
  it("adds the ad's facts, its cleaned ad and the key of its content, which jobs with the same content share", () => {
    const raw = { descriptionPlain: DRIVER_AD };
    const read = storedRaw("ashby", "Delivery Driver", raw);
    assert.deepEqual(read.facts, { level: "mid" });
    assert.equal(typeof read.ad, "string");
    assert.equal(
      read.content_key,
      createHash("sha256")
        .update(documentText("Delivery Driver", read.ad as string))
        .digest("hex"),
    );
    assert.equal(storedRaw("ashby", "Delivery Driver", { ...raw }).content_key, read.content_key);
    assert.notEqual(storedRaw("ashby", "Courier", raw).content_key, read.content_key);
  });

  it("leaves out the paragraphs its company repeats in other ads", () => {
    const repeated = new Set([paragraphKey("We are a family business that has delivered for local shops for thirty years.")]);
    const raw = { descriptionPlain: DRIVER_AD.replace("About us\n", "") };
    assert.match(storedRaw("ashby", "Delivery Driver", raw).ad as string, /family business/);
    assert.doesNotMatch(storedRaw("ashby", "Delivery Driver", raw, { repeated }).ad as string, /family business/);
  });

  it("saves a job with too little ad as having none: a null ad and no key, its facts still read", () => {
    const read = storedRaw("ashby", "Delivery Driver", { descriptionPlain: "You must have 2+ years of experience driving." });
    assert.equal(read.ad, null);
    assert.equal(read.content_key, undefined);
    assert.deepEqual(read.facts, { level: "mid" });
  });

  it("reads again what a job saved before had, and leaves no key on a job with no content", () => {
    const saved = storedRaw("ashby", "Delivery Driver", { descriptionPlain: DRIVER_AD });
    const edited = storedRaw("ashby", "Delivery Driver", { ...saved, descriptionPlain: "" });
    assert.equal(edited.content_key, undefined);
    assert.equal(edited.ad, null);
    assert.deepEqual(edited.facts, storedRaw("ashby", "Delivery Driver", {}).facts);
  });

  it("adds its summary and its title without stage words, which matching reads", () => {
    const read = storedRaw("ashby", "Graduate Delivery Driver - Sydney", { descriptionPlain: DRIVER_AD });
    assert.equal(read.summary, "Role: delivery driver - sydney. Level: entry.");
    assert.equal(read.clean_title, "delivery driver - sydney");
  });

  it("reads the summary and title again rather than keeping a saved job's", () => {
    const read = storedRaw("ashby", "Courier", { descriptionPlain: DRIVER_AD, summary: "old", clean_title: "old" });
    assert.match(read.summary as string, /^Role: courier\./);
    assert.equal(read.clean_title, "courier");
  });
});

describe("what storedRaw keeps", () => {
  it("keeps the ad, the description and what was read from them, and nothing else", () => {
    const raw = {
      description: "Drive",
      descriptionPlain: "Drive",
      lists: [],
      facts: {},
      ad: "Drive",
      content_key: "k",
      summary: "Role: drive.",
      clean_title: "drive",
      source: "prosple",
      location: "Sydney",
      id: 7,
    };
    assert.deepEqual(Object.keys(storedRaw("prosple", "Drive", raw)).sort(), ["ad", "clean_title", "description", "facts", "summary"]);
  });

  it("reads the same text and facts from what's kept as from the board's whole job, on every board", () => {
    const fixtures = JSON.parse(readFileSync(new URL("../parse/tests/fixtures/metadata.json", import.meta.url), "utf8")) as {
      board: JobBoard;
      title: string;
      raw: Record<string, unknown>;
    }[];
    for (const { board, title, raw } of fixtures) {
      const raw2 = { ...raw, description: raw.description ?? `<p>${title}: you must hold a current driver licence.</p>` };
      assert.deepEqual(storedRaw(board, title, storedRaw(board, title, raw2)), storedRaw(board, title, raw2), board);
    }
  });
});

describe("jobDescription", () => {
  it("prefers the plain text description", () => {
    assert.equal(jobDescription("ashby", { descriptionPlain: "Build APIs.", descriptionHtml: "<p>ignored</p>" }), "Build APIs.");
  });

  it("decodes Greenhouse's escaped HTML before removing tags", () => {
    assert.equal(
      jobDescription("greenhouse", { content: "&lt;p&gt;Ship &amp;amp; scale&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Node.js&lt;/li&gt;&lt;/ul&gt;" }),
      "Ship & scale\n- Node.js",
    );
  });

  it("adds Lever's requirement lists", () => {
    assert.equal(
      jobDescription("lever", {
        descriptionPlain: "About the role.",
        lists: [{ text: "Requirements", content: "<li>5 years TypeScript</li><li>AWS</li>" }],
      }),
      "About the role.\nRequirements\n- 5 years TypeScript\n- AWS",
    );
  });

  it("adds Lever's closing section after the lists", () => {
    assert.equal(
      jobDescription("lever", {
        descriptionPlain: "About the role.",
        lists: [{ text: "Requirements", content: "<li>AWS</li>" }],
        additionalPlain: "Must hold Australian working rights.",
      }),
      "About the role.\nRequirements\n- AWS\nMust hold Australian working rights.",
    );
  });

  it("is empty when the board's listing has no description", () => {
    assert.equal(jobDescription("workday", { title: "Engineer", externalPath: "/job/1" }), "");
  });
});

describe("htmlToText", () => {
  it("drops scripts and styles and keeps line breaks", () => {
    assert.equal(htmlToText("<style>p{}</style><p>One</p><p>Two<br>Three&nbsp;&#8211; four</p>"), "One\nTwo\nThree – four");
  });

  it("decodes typographic entities, even when Greenhouse escaped them twice", () => {
    assert.equal(
      jobDescription("greenhouse", {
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
  board: JobBoard;
  title: string;
  raw: Record<string, unknown>;
}[];
const ad = (board: JobBoard) => cleanAd(jobDescription(board, ADS.find((a) => a.board === board)!.raw)) ?? "";

// A paragraph of about 120 characters about the subject.
const para = (subject: string) => `${subject}: ${"this sentence is here to make the paragraph long enough to count. ".repeat(2).trim()}`;
const plain = (...lines: string[]) => lines.join("\n");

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
    assert.equal(cleanAd(""), null);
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
    assert.equal(
      cleanAd(jobDescription("lever", raw)),
      [para("Company"), "What you'll do", `- ${para("Duty")}`, para("Closing")].join("\n"),
    );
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
