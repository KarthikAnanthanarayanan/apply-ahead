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

  it("is graduated with nothing in progress, school left out", () => {
    assert.equal(personStage([], DEC_2026), "graduated");
    assert.equal(personStage([study("Bachelor of Arts", 2024, true), study("HSC", 2027, false)], DEC_2026), "graduated");
  });

  it("goes by the soonest of several in progress", () => {
    assert.equal(personStage([study("Master of IT", 2029, false), study("Diploma of IT", 2026, false)], JUN_2026), "final");
  });

  it("doesn't make a student of an apprentice, a trainee, a short course or study beside a career", () => {
    assert.equal(personStage([study("Certificate III in Electrotechnology Electrician", 2028, false)], DEC_2026), "graduated");
    assert.equal(personStage([study("Certificate III in Early Childhood Education and Care", 2027, false)], DEC_2026), "graduated");
    assert.equal(personStage([study("Google Data Analytics Professional Certificate", 2027, false)], DEC_2026), "graduated");
    assert.equal(personStage([study("Higher School Certificate", 2027, false)], DEC_2026), "graduated");
    assert.equal(personStage([study("Victorian Certificate of Education", 2027, false)], DEC_2026), "graduated");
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
