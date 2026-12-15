import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { askGeminiForProfile, buildResumeParsingInstruction } from "../askGeminiForProfile.js";
import { academicYear } from "../personStageAndGrade.js";
import { answerWith, gemini } from "./fakeResumeAndGemini.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const RESUME_PARSING_INSTRUCTION = buildResumeParsingInstruction();

describe("buildResumeParsingInstruction", () => {
  it("ends with today's date and has years worked out from the role dates", () => {
    assert.match(RESUME_PARSING_INSTRUCTION, /Today is \d{1,2} \w+ \d{4}\. A student expecting to finish in \d{4} or later/);
    assert.match(
      RESUME_PARSING_INSTRUCTION,
      /calculated from the start and end dates of the roles in experience, counting a current role up to today/,
    );
    assert.match(RESUME_PARSING_INSTRUCTION, /Never copy a number the resume states about itself/);
    assert.match(RESUME_PARSING_INSTRUCTION, /level is the seniority .* the years_experience you calculated second/);
  });

  it("keeps suggested roles at or above their current role, distinct, and at least 3", () => {
    assert.match(RESUME_PARSING_INSTRUCTION, /never a title more junior than their current one/);
    assert.match(RESUME_PARSING_INSTRUCTION, /Never return synonyms, spelling variants, abbreviations/);
    assert.match(RESUME_PARSING_INSTRUCTION, /Always return at least 3 and at most 5\./);
    assert.match(RESUME_PARSING_INSTRUCTION, /"Software Engineer Intern", "Software Engineer", "Data Analyst Intern", "Data Analyst"/);
  });

  it("asks for a summary without a subject, name or pronouns", () => {
    assert.match(RESUME_PARSING_INSTRUCTION, /summary is two sentences without a subject/);
    assert.match(RESUME_PARSING_INSTRUCTION, /Never their name, and never a pronoun for them/);
    assert.doesNotMatch(RESUME_PARSING_INSTRUCTION, /third person/);
  });

  it("asks for each qualification in parts, and puts every licence and certification in skills, exactly as named", () => {
    assert.match(RESUME_PARSING_INSTRUCTION, /qualification: the qualification as named/);
    assert.match(RESUME_PARSING_INSTRUCTION, /completed: false while they're still studying for it/);
    assert.match(
      RESUME_PARSING_INSTRUCTION,
      /Every licence, registration, clearance and certification the resume names always goes in skills/,
    );
  });
});

const parsed = (graduationYear: number, roles: string[]) => ({
  summary: "Studies computer science.",
  level: "entry",
  years_experience: 0,
  suggested_roles: roles,
  skills: [],
  experience: [],
  education: [{ qualification: "Bachelor of Computer Science", institution: null, graduation_year: graduationYear, completed: false }],
  projects: [],
});
const roles = async (graduationYear: number, suggested: string[]) => {
  gemini(() => answerWith(parsed(graduationYear, suggested)));
  return (await askGeminiForProfile("Resume: ...")).suggested_roles;
};

describe("a student's suggested roles", () => {
  const thisAcademicYear = academicYear(new Date());

  it("are internships only, more than a year from finishing: a plain, graduate or junior title becomes its internship", async () => {
    assert.deepEqual(
      await roles(thisAcademicYear + 1, [
        "Software Engineer Intern",
        "Software Engineer",
        "Graduate Data Analyst",
        "Junior UX Designer",
        "Cybersecurity Internship",
      ]),
      ["Software Engineer Intern", "Data Analyst Intern", "UX Designer Intern", "Cybersecurity Internship"],
    );
  });

  it("keep graduate and entry roles within a year of finishing, and for anyone not studying", async () => {
    const suggested = ["Software Engineer Intern", "Software Engineer", "Data Analyst"];
    assert.deepEqual(await roles(thisAcademicYear, suggested), suggested);
    gemini(() => answerWith({ ...parsed(2020, suggested), education: [] }));
    assert.deepEqual((await askGeminiForProfile("Resume: ...")).suggested_roles, suggested);
  });

  it("are asked for as at least 3 distinct internship tracks, with the first graduation year that's more than a year away", () => {
    assert.match(
      RESUME_PARSING_INSTRUCTION,
      new RegExp(`finish in ${thisAcademicYear + 1} or later is more than a year from finishing\\.$`),
    );
    assert.match(RESUME_PARSING_INSTRUCTION, /internships only/);
    assert.match(RESUME_PARSING_INSTRUCTION, /at least 3 tracks/);
    assert.match(RESUME_PARSING_INSTRUCTION, /never a specialisation or subset of another/);
  });

  it("read the same once made internships are one", async () => {
    assert.deepEqual(await roles(thisAcademicYear + 1, ["Software Engineer", "Graduate Software Engineer", "software engineer intern"]), [
      "Software Engineer Intern",
    ]);
  });
});
