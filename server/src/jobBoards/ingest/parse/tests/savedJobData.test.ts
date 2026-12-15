import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { embeddingText } from "../../../../matching/ai/embedding/embedAndSave.js";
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
  it("adds the job's level, its cleaned ad and the key of its content, which jobs with the same content share", () => {
    const raw = { descriptionPlain: DRIVER_AD };
    const read = jobDataToSave("ashby", "Delivery Driver", raw, "mid", NONE);
    assert.equal(read.level, "mid");
    assert.equal(typeof read.ad, "string");
    assert.equal(
      read.content_key,
      createHash("sha256")
        .update(embeddingText({ title: "Delivery Driver", ad: read.ad as string }))
        .digest("hex"),
    );
    assert.equal(jobDataToSave("ashby", "Delivery Driver", { ...raw }, undefined, NONE).content_key, read.content_key);
    assert.notEqual(jobDataToSave("ashby", "Courier", raw, undefined, NONE).content_key, read.content_key);
  });

  it("leaves out the paragraphs its company repeats in other ads", () => {
    const repeated = new Set([paragraphKey("We are a family business that has delivered for local shops for thirty years.")]);
    const raw = { descriptionPlain: DRIVER_AD.replace("About us\n", "") };
    assert.match(jobDataToSave("ashby", "Delivery Driver", raw, undefined, NONE).ad as string, /family business/);
    assert.doesNotMatch(jobDataToSave("ashby", "Delivery Driver", raw, undefined, repeated).ad as string, /family business/);
  });

  it("saves a job with too little ad as having none: a null ad and no key, its level still saved", () => {
    const read = jobDataToSave(
      "ashby",
      "Delivery Driver",
      { descriptionPlain: "You must have 2+ years of experience driving." },
      "mid",
      NONE,
    );
    assert.equal(read.ad, null);
    assert.equal(read.content_key, undefined);
    assert.equal(read.level, "mid");
  });

  it("reads again what a job saved before had, and leaves no key on a job with no content", () => {
    const saved = jobDataToSave("ashby", "Delivery Driver", { descriptionPlain: DRIVER_AD }, "mid", NONE);
    const edited = jobDataToSave("ashby", "Delivery Driver", { ...saved, descriptionPlain: "" }, undefined, NONE);
    assert.equal(edited.content_key, undefined);
    assert.equal(edited.ad, null);
    assert.equal(edited.level, undefined);
  });

  it("adds its title without stage words, which matching reads, and reads it again rather than keeping a saved job's", () => {
    const read = jobDataToSave("ashby", "Graduate Delivery Driver - Sydney", { descriptionPlain: DRIVER_AD }, "entry", NONE);
    assert.equal(read.clean_title, "delivery driver - sydney");
    assert.equal(
      jobDataToSave("ashby", "Courier", { descriptionPlain: DRIVER_AD, clean_title: "old" }, undefined, NONE).clean_title,
      "courier",
    );
  });
});

describe("what jobDataToSave keeps", () => {
  it("keeps the ad, the description and what was read from them, nothing a column holds, and no summary", () => {
    const raw = {
      description: "Drive",
      descriptionPlain: "Drive",
      lists: [],
      facts: { level: "mid", stage: "graduate" },
      ad: "Drive",
      content_key: "k",
      summary: "Role: drive.",
      clean_title: "drive",
      title: "Drive",
      employment_type: "graduate",
      location: "Sydney",
      id: 7,
    };
    assert.deepEqual(Object.keys(jobDataToSave("prosple", "Drive", raw, "entry", NONE)).sort(), [
      "ad",
      "clean_title",
      "description",
      "level",
    ]);
  });

  it("reads the same text from what's kept as from the board's whole job, on every board", () => {
    const fixtures = JSON.parse(readFileSync(new URL("./fixtures/metadata.json", import.meta.url), "utf8")) as {
      board: JobBoard;
      title: string;
      raw: Record<string, unknown>;
    }[];
    for (const { board, title, raw } of fixtures) {
      const raw2 = { ...raw, description: raw.description ?? `<p>${title}: you must hold a current driver licence.</p>` };
      assert.deepEqual(
        jobDataToSave(board, title, jobDataToSave(board, title, raw2, "mid", NONE), "mid", NONE),
        jobDataToSave(board, title, raw2, "mid", NONE),
        board,
      );
    }
  });
});
