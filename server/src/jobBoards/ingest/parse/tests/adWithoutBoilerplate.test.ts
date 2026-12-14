import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { JobBoard } from "../../../clients/common/types.js";
import { cleanAd, MAX_AD_CHARS, MIN_AD_CHARS, paragraphKey, repeatedParagraphs } from "../adWithoutBoilerplate.js";
import { jobDescription } from "../descriptionText.js";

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
