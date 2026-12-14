import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { documentText } from "../../../../ai/embedAndSave.js";
import type { JobBoard } from "../../../clients/common/types.js";
import { paragraphKey } from "../adWithoutBoilerplate.js";
import { jobDataToSave } from "../savedJobData.js";

const NONE = new Set<string>(); // no boilerplate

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

describe("jobDataToSave", () => {
  it("adds the job's facts, its cleaned ad and the key of its content, which jobs with the same content share", () => {
    const raw = { descriptionPlain: DRIVER_AD };
    const read = jobDataToSave("ashby", "Delivery Driver", raw, { level: "mid" }, null, NONE);
    assert.deepEqual(read.facts, { level: "mid" });
    assert.equal(typeof read.ad, "string");
    assert.equal(
      read.content_key,
      createHash("sha256")
        .update(documentText("Delivery Driver", read.ad as string))
        .digest("hex"),
    );
    assert.equal(jobDataToSave("ashby", "Delivery Driver", { ...raw }, {}, null, NONE).content_key, read.content_key);
    assert.notEqual(jobDataToSave("ashby", "Courier", raw, {}, null, NONE).content_key, read.content_key);
  });

  it("leaves out the paragraphs its company repeats in other ads", () => {
    const repeated = new Set([paragraphKey("We are a family business that has delivered for local shops for thirty years.")]);
    const raw = { descriptionPlain: DRIVER_AD.replace("About us\n", "") };
    assert.match(jobDataToSave("ashby", "Delivery Driver", raw, {}, null, NONE).ad as string, /family business/);
    assert.doesNotMatch(jobDataToSave("ashby", "Delivery Driver", raw, {}, null, repeated).ad as string, /family business/);
  });

  it("saves a job with too little ad as having none: a null ad and no key, its facts still saved", () => {
    const read = jobDataToSave(
      "ashby",
      "Delivery Driver",
      { descriptionPlain: "You must have 2+ years of experience driving." },
      { level: "mid" },
      null,
      NONE,
    );
    assert.equal(read.ad, null);
    assert.equal(read.content_key, undefined);
    assert.deepEqual(read.facts, { level: "mid" });
  });

  it("reads again what a job saved before had, and leaves no key on a job with no content", () => {
    const saved = jobDataToSave("ashby", "Delivery Driver", { descriptionPlain: DRIVER_AD }, {}, null, NONE);
    const edited = jobDataToSave("ashby", "Delivery Driver", { ...saved, descriptionPlain: "" }, {}, null, NONE);
    assert.equal(edited.content_key, undefined);
    assert.equal(edited.ad, null);
    assert.deepEqual(edited.facts, jobDataToSave("ashby", "Delivery Driver", {}, {}, null, NONE).facts);
  });

  it("adds its summary and its title without stage words, which matching reads", () => {
    const read = jobDataToSave(
      "ashby",
      "Graduate Delivery Driver - Sydney",
      { descriptionPlain: DRIVER_AD },
      { level: "entry" },
      null,
      NONE,
    );
    assert.equal(read.summary, "Role: delivery driver - sydney. Level: entry.");
    assert.equal(read.clean_title, "delivery driver - sydney");
  });

  it("reads the summary and title again rather than keeping a saved job's", () => {
    const read = jobDataToSave("ashby", "Courier", { descriptionPlain: DRIVER_AD, summary: "old", clean_title: "old" }, {}, null, NONE);
    assert.match(read.summary as string, /^Role: courier\./);
    assert.equal(read.clean_title, "courier");
  });
});

describe("what jobDataToSave keeps", () => {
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
    assert.deepEqual(Object.keys(jobDataToSave("prosple", "Drive", raw, {}, null, NONE)).sort(), [
      "ad",
      "clean_title",
      "description",
      "facts",
      "summary",
    ]);
  });

  it("reads the same text and facts from what's kept as from the board's whole job, on every board", () => {
    const fixtures = JSON.parse(readFileSync(new URL("./fixtures/metadata.json", import.meta.url), "utf8")) as {
      board: JobBoard;
      title: string;
      raw: Record<string, unknown>;
    }[];
    for (const { board, title, raw } of fixtures) {
      const raw2 = { ...raw, description: raw.description ?? `<p>${title}: you must hold a current driver licence.</p>` };
      assert.deepEqual(
        jobDataToSave(board, title, jobDataToSave(board, title, raw2, {}, null, NONE), {}, null, NONE),
        jobDataToSave(board, title, raw2, {}, null, NONE),
        board,
      );
    }
  });
});
