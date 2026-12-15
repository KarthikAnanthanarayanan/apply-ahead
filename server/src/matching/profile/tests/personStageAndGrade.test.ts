import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ResumeProfile } from "../profileSchemas.js";
import { personGrade, personStage } from "../personStageAndGrade.js";

const DEC_2026 = new Date("2026-12-04T00:00:00Z");
const JUN_2026 = new Date("2026-06-04T00:00:00Z");
const study = (qualification: string, graduation_year: number | null, completed: boolean): ResumeProfile["education"][number] => ({
  qualification,
  institution: null,
  graduation_year,
  completed,
});

describe("personStage", () => {
  it("is final-year when a degree in progress ends this academic year, which turns over in November", () => {
    assert.equal(personStage([study("Bachelor of Science", 2026, false)], JUN_2026), "final");
    assert.equal(personStage([study("Bachelor of Science", 2027, false)], JUN_2026), "early");
    assert.equal(personStage([study("Bachelor of Science", 2027, false)], DEC_2026), "final");
    assert.equal(personStage([study("Bachelor of Science", null, false)], DEC_2026), "early");
  });

  it("is graduated with nothing in progress", () => {
    assert.equal(personStage([], DEC_2026), "graduated");
    assert.equal(personStage([study("Bachelor of Arts", 2024, true)], DEC_2026), "graduated");
  });

  it("is early when any one in progress ends more than a year away", () => {
    assert.equal(personStage([study("Master of IT", 2029, false), study("Diploma of IT", 2026, false)], JUN_2026), "early");
  });

  it("doesn't make a student of study beside a career", () => {
    assert.equal(personStage([study("Master of Data Science", 2028, false)], DEC_2026, "mid"), "graduated");
    assert.equal(personStage([study("Master of Data Science", 2028, false)], DEC_2026, "entry"), "early");
  });
});

describe("personGrade", () => {
  it("splits entry by a year of experience", () => {
    assert.equal(personGrade("entry", null), 0);
    assert.equal(personGrade("entry", 0), 0);
    assert.equal(personGrade("entry", 2), 1);
    assert.equal(personGrade("mid", 4), 2);
    assert.equal(personGrade("senior", 9), 3);
  });
});
