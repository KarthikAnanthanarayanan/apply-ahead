import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { profileText } from "../profileContents.js";

const PROFILE = {
  wanted_roles: ["Software Engineer"],
  level: "entry" as const,
  years_experience: 0,
  skills: ["TypeScript", "React"],
  education: [{ qualification: "Bachelor of Computer Science", institution: "UNSW", graduation_year: 2027, completed: false }],
  experience: [
    { title: "Software Engineering Intern", company: "Atlassian", start: "Nov 2025", end: "Feb 2026", highlights: ["Built a Jira plugin"] },
  ],
  projects: [{ name: "UniEats", description: "A food ordering app for campus cafes", tools: ["Next.js"] }],
  contact: {},
  achievements: [],
  certifications: ["AWS Certified Cloud Practitioner, 2025"],
};

describe("profileText", () => {
  it("names the level, education, skills, certifications, roles held and where, and projects", () => {
    assert.equal(
      profileText(PROFILE),
      [
        "Level: entry",
        "Education: Bachelor of Computer Science, UNSW (expected 2027)",
        "Skills: TypeScript, React",
        "Certifications: AWS Certified Cloud Practitioner, 2025",
        "Experience: Software Engineering Intern at Atlassian",
        "Projects: UniEats: A food ordering app for campus cafes (Next.js)",
      ].join("\n"),
    );
  });

  it("leaves out role highlights and empty sections, and keeps each project's description to 150 characters", () => {
    const text = profileText({
      ...PROFILE,
      skills: [],
      certifications: [],
      education: [{ qualification: "Bachelor of IT", institution: "UTS", graduation_year: 2022, completed: true }],
      projects: [{ name: "UniEats", description: "x".repeat(200), tools: [] }],
    });
    assert.doesNotMatch(text, /Jira plugin|Skills|Certifications/);
    assert.match(text, /^Education: Bachelor of IT, UTS \(2022\)$/m);
    assert.match(text, new RegExp(`^Projects: UniEats: ${"x".repeat(150)}$`, "m"));
  });

  it("never leaves half an emoji where a description is cut", () => {
    const text = profileText({ ...PROFILE, projects: [{ name: "UniEats", description: `${"x".repeat(149)}🚀`, tools: [] }] });
    assert.ok(text.isWellFormed());
  });

  it("names an entry-level person with a year or more of experience junior", () => {
    assert.match(profileText({ ...PROFILE, years_experience: 2 }), /^Level: junior$/m);
  });
});
