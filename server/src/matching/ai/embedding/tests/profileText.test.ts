import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { profileHash, profileText } from "../profileText.js";

const PROFILE = {
  wanted_roles: ["Software Engineer"],
  level: "entry" as const,
  years_experience: 0,
  skills: ["TypeScript", "React"],
  education: [{ qualification: "Bachelor of Computer Science", institution: "UNSW", graduation_year: 2027, completed: false }],
  experience: [
    { title: "Software Engineering Intern", company: "Atlassian", start: "Nov 2025", end: "Feb 2026", highlights: ["Built a Jira plugin"] },
  ],
  projects: [{ name: "UniEats", description: "A food ordering app for campus cafes, email me at jo@example.com", tools: ["Next.js"] }],
};

describe("profileText", () => {
  it("names the level, education, skills, roles held and where, and projects", () => {
    assert.equal(
      profileText(PROFILE),
      [
        "Level: entry",
        "Education: Bachelor of Computer Science, UNSW (expected 2027)",
        "Skills: TypeScript, React",
        "Experience: Software Engineering Intern at Atlassian",
        "Projects: UniEats: A food ordering app for campus cafes, email me at (Next.js)",
      ].join("\n"),
    );
  });

  it("leaves out role highlights and contact details", () => {
    const text = profileText({
      ...PROFILE,
      education: [
        { qualification: "Bachelor of IT, 0412 345 678, https://jo.dev", institution: "UTS", graduation_year: 2022, completed: true },
      ],
    });
    assert.doesNotMatch(text, /Jira plugin|0412|jo\.dev|@/);
    assert.match(text, /Bachelor of IT.*UTS \(2022\)/);
  });

  it("names an entry-level person with a year or more of experience junior", () => {
    assert.match(profileText({ ...PROFILE, years_experience: 2 }), /^Level: junior$/m);
  });
});

describe("profileHash", () => {
  it("is the same for the same text only", () => {
    assert.equal(profileHash("Level: entry"), profileHash("Level: entry"));
    assert.notEqual(profileHash("Level: entry"), profileHash("Level: mid"));
  });
});
