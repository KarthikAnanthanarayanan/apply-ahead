import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { askGeminiForProfile, buildResumeParsingInstruction, internshipsOnly, summaryNamesCandidate } from "../askGeminiForProfile.js";
import { academicYear } from "../personStageAndGrade.js";
import { answerWith, gemini, PROFILE, quietly } from "./fakeResumeAndGemini.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const RESUME_PARSING_INSTRUCTION = buildResumeParsingInstruction(new Date("2026-12-02T00:00:00Z"));

describe("buildResumeParsingInstruction", () => {
  it("gives today's date in Sydney and has years worked out from the role dates", () => {
    const instruction = buildResumeParsingInstruction(new Date("2026-12-01T14:00:00Z"));
    assert.match(instruction, /Today is 2 December 2026\./);
    assert.match(instruction, /calculated from the start and end dates of the roles in experience, counting a current role up to today/);
    assert.match(instruction, /Never copy a number the resume states about itself/);
    assert.match(instruction, /level is the seniority .* the years_experience you calculated second/);
  });

  it("is the same on every day up to the date at its end, so Gemini can cache it", () => {
    const one = buildResumeParsingInstruction(new Date("2026-12-01T00:00:00Z"));
    const other = buildResumeParsingInstruction(new Date("2027-03-15T00:00:00Z"));
    const prefix = one.slice(0, one.lastIndexOf("Today is"));
    assert.ok(prefix.length > 1000);
    assert.ok(other.startsWith(prefix));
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
  candidate_name: null,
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
    const instruction = buildResumeParsingInstruction(new Date("2026-12-06T00:00:00+11:00"));
    assert.match(instruction, /A student expecting to finish in 2028 or later is more than a year from finishing\.$/);
    assert.match(buildResumeParsingInstruction(new Date("2026-06-15T00:00:00+10:00")), /finish in 2027 or later/);
    assert.match(instruction, /internships only/);
    assert.match(instruction, /at least 3 tracks/);
    assert.match(instruction, /never a specialisation or subset of another/);
  });

  it("read the same once made internships are one", () => {
    assert.deepEqual(internshipsOnly(["Software Engineer", "Graduate Software Engineer", "software engineer intern"]), [
      "Software Engineer Intern",
    ]);
  });
});

describe("summaryNamesCandidate", () => {
  it("finds any part of the name, or he or she", () => {
    assert.equal(summaryNamesCandidate("Liam Nguyen studies CS at UNSW.", "Liam Nguyen"), true);
    assert.equal(summaryNamesCandidate("Nguyen builds web apps.", "Liam Nguyen"), true);
    assert.equal(summaryNamesCandidate("CS student at UNSW. He is strongest at React.", null), true);
    assert.equal(summaryNamesCandidate("Strongest at her ward's wound care.", null), true);
  });

  it("leaves a subjectless summary alone, and a name that is also a word", () => {
    assert.equal(summaryNamesCandidate("CS student at UNSW. Strongest at React.", "Liam Nguyen"), false);
    assert.equal(summaryNamesCandidate("Engineer who will grant access fast.", "Will Grant"), false);
    assert.equal(summaryNamesCandidate("Shell scripting and theming.", "He Li"), false);
  });
});

// Gemini answers each request with the next of these summaries, in a profile naming Jane Citizen.
const geminiSummaries = (...summaries: string[]) => {
  let i = 0;
  return gemini(() => answerWith({ ...PROFILE, summary: summaries[i++], candidate_name: "Jane Citizen" }));
};

describe("askGeminiForProfile", () => {
  it("asks once when the summary leaves the name out, and never stores the name", async () => {
    const calls = geminiSummaries("CPA in retail. Strongest at close.");
    const result = await askGeminiForProfile("Resume");
    assert.equal(calls.count, 1);
    assert.equal(result.summary, "CPA in retail. Strongest at close.");
    assert.equal("candidate_name" in result, false);
  });

  it("asks again when the summary names them", async () => {
    const calls = geminiSummaries("Jane Citizen is a CPA.", "CPA in retail. Strongest at close.");
    assert.equal((await quietly(() => askGeminiForProfile("Resume"))).summary, "CPA in retail. Strongest at close.");
    assert.equal(calls.count, 2);
  });

  it("drops only the sentences that name them when the second answer names them too", async () => {
    const calls = geminiSummaries("Jane is a CPA.", "Jane Citizen is a CPA. Strongest at month-end close. She cut it to 6 days.");
    assert.equal((await quietly(() => askGeminiForProfile("Resume"))).summary, "Strongest at month-end close.");
    assert.equal(calls.count, 2);
  });

  it("keeps a number's decimal point inside its sentence", async () => {
    geminiSummaries("Jane is a CPA.", "Jane is a CPA. Cut close by 4.5 days in Xero.");
    assert.equal((await quietly(() => askGeminiForProfile("Resume"))).summary, "Cut close by 4.5 days in Xero.");
  });
});
