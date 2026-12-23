import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { ConfirmedProfileSchema, ResumeProfileSchema } from "../profileSchemas.js";
import { buildResumeParsingInstruction } from "../../parsing/askGeminiForProfile.js";

const RESUME_PARSING_INSTRUCTION = buildResumeParsingInstruction();

const PROFILE = {
  level: "entry",
  years_experience: 1,
  suggested_roles: ["Software Engineer"],
  skills: ["React"],
  experience: [],
  education: [{ qualification: "Bachelor of IT", institution: "UTS", graduation_year: 2025, completed: true }],
  projects: [],
  contact: {},
  achievements: [],
  certifications: [],
};

describe("ConfirmedProfileSchema", () => {
  it("cuts a role to 100 characters without leaving half an emoji, which the database refuses", () => {
    const { wanted_roles } = ConfirmedProfileSchema.parse({ level: "mid", wanted_roles: [`${"a".repeat(99)}😀`, "b".repeat(101)] });
    assert.deepEqual(wanted_roles, ["a".repeat(99), "b".repeat(100)]);
  });

  it("cuts every list and text a client can send", () => {
    const many = Array(500).fill("a");
    const parsed = ConfirmedProfileSchema.parse({
      level: "mid",
      wanted_roles: ["Nurse"],
      skills: ["s".repeat(60_000)],
      education: Array(500).fill({ qualification: "BSc", institution: null, graduation_year: null, completed: true }),
      experience: Array(500).fill({ title: "Nurse", company: null, start: null, end: null, highlights: many }),
      projects: Array(500).fill({ name: "P", description: "D", tools: many }),
    });
    const { skills, education, experience, projects } = parsed;
    assert.deepEqual([skills[0]!.length, education.length, experience.length, projects.length], [5_000, 20, 40, 40]);
    assert.deepEqual([experience[0]!.highlights.length, projects[0]!.tools.length], [40, 40]);
  });
});

describe("ResumeProfileSchema", () => {
  it("drops fields older parses had, and keeps each text trimmed on one line", () => {
    const parsed = ResumeProfileSchema.parse({
      ...PROFILE,
      full_name: "Jane Citizen",
      work_rights: "visa",
      experience: [{ title: " Developer ", company: "Acme\nPty", start: "2024-01", end: null, highlights: [" Built X "] }],
    });
    for (const field of ["full_name", "work_rights"]) assert.equal(field in parsed, false, field);
    assert.deepEqual(parsed.experience, [
      { title: "Developer", company: "Acme Pty", start: "2024-01", end: null, highlights: ["Built X"] },
    ]);
  });

  it("tells Gemini each list's limit, and asks for every field the parsing rules describe", () => {
    type ArraySchema = { maxItems?: number; items: { properties: Record<string, { maxItems?: number }> } };
    const schema = z.toJSONSchema(ResumeProfileSchema, { io: "input" }) as { required: string[]; properties: Record<string, ArraySchema> };
    const { properties } = schema;
    assert.equal(properties.skills!.maxItems, 30);
    assert.equal(properties.education!.maxItems, 4);
    assert.equal(properties.experience!.maxItems, 8);
    assert.equal(properties.experience!.items.properties.highlights!.maxItems, 6);
    assert.equal(properties.projects!.maxItems, 6);
    for (const field of ["projects", "experience", "education", "skills", "suggested_roles", "contact", "achievements", "certifications"]) {
      assert.ok(schema.required.includes(field), `${field} isn't required`);
      assert.ok(RESUME_PARSING_INSTRUCTION.includes(field), `the rules don't mention ${field}`);
    }
    assert.doesNotMatch(RESUME_PARSING_INSTRUCTION, /candidate_name|work_rights|citizen|visa|where they live/i);
  });

  it("keeps years of experience from 0 to 60, and leaves out blank suggested roles", () => {
    const parsed = ResumeProfileSchema.parse({ ...PROFILE, years_experience: 75, suggested_roles: ["Software Engineer", " "] });
    assert.equal(parsed.years_experience, 60);
    assert.equal(ResumeProfileSchema.parse({ ...PROFILE, years_experience: -2 }).years_experience, 0);
    assert.deepEqual(parsed.suggested_roles, ["Software Engineer"]);
  });

  it("refuses an answer without projects", () => {
    const { projects: _projects, ...withoutProjects } = PROFILE;
    assert.equal(ResumeProfileSchema.safeParse(withoutProjects).success, false);
  });
});
