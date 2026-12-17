import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConfirmedProfile } from "../../matching/profile/helpers/profileSchemas.js";
import { buildTailorPrompt, tailorLinks } from "../tailorPrompt.js";

const PROFILE: ConfirmedProfile = {
  wanted_roles: ["Software Engineer"],
  level: "entry",
  years_experience: 1,
  education: [
    {
      qualification: "Bachelor of Computer Science",
      institution: "University of New South Wales",
      graduation_year: 2027,
      completed: false,
      grade: "WAM 84.5",
    },
  ],
  skills: ["TypeScript", "JavaScript", "React", "Node.js", "Python", "Java", "PostgreSQL", "Git"],
  experience: [
    {
      title: "Software Engineering Intern",
      company: "Canva",
      start: "2025-12",
      end: "2026-02",
      highlights: [
        "Built a React and TypeScript feature flag dashboard used by 40 engineers",
        "Wrote Jest tests that raised coverage from 61% to 84%",
      ],
    },
    {
      title: "Casual Crew Member",
      company: "Boost Juice",
      start: "2023-03",
      end: "2025-11",
      highlights: ["Served 200+ customers a shift during peak times"],
    },
  ],
  projects: [
    {
      name: "UniEats",
      description: "a meal deal finder for UNSW students. 1,100 monthly users.",
      tools: ["Next.js", "Node.js", "PostgreSQL"],
    },
  ],
  contact: {
    name: "Liam Nguyen",
    phone: "0412 345 678",
    email: "liam.nguyen@example.com",
    location: "Sydney NSW",
    linkedin: "linkedin.com/in/liamnguyen",
    github: null,
    website: null,
  },
  achievements: ["Dean's List 2025", "President, UNSW Computing Society"],
  certifications: ["AWS Certified Cloud Practitioner, 2025"],
};

const JOB = {
  title: "Winter Software Engineering Intern 2027",
  company: "Harbourline Payments",
  ad: "Join our payments platform team for 12 weeks. You will build and test REST APIs in Java, work with PostgreSQL, and ship to production with code review in Git.",
};

describe("buildTailorPrompt", () => {
  it("builds the instructions, then the job, the profile and what to give back", () => {
    const prompt = buildTailorPrompt({ job: JOB, user: { name: "Liam N" }, profile: PROFILE });
    assert.ok(prompt.startsWith("You are an expert Australian resume writer for students and graduates."));
    assert.equal(
      prompt.slice(prompt.indexOf("\n\nTHE JOB\n") + 2),
      [
        "THE JOB",
        "Winter Software Engineering Intern 2027 at Harbourline Payments",
        `Ad: ${JOB.ad}`,
        "",
        "MY PROFILE",
        "Name: Liam Nguyen",
        "Contact: 0412 345 678 | liam.nguyen@example.com | Sydney NSW | linkedin.com/in/liamnguyen",
        "Education: Bachelor of Computer Science, University of New South Wales, expected 2027, WAM 84.5",
        "Skills: TypeScript, JavaScript, React, Node.js, Python, Java, PostgreSQL, Git",
        "Experience:",
        "- Software Engineering Intern at Canva (Dec 2025 – Feb 2026)",
        "  - Built a React and TypeScript feature flag dashboard used by 40 engineers",
        "  - Wrote Jest tests that raised coverage from 61% to 84%",
        "- Casual Crew Member at Boost Juice (Mar 2023 – Nov 2025)",
        "  - Served 200+ customers a shift during peak times",
        "Projects:",
        "- UniEats: a meal deal finder for UNSW students. 1,100 monthly users. (Next.js, Node.js, PostgreSQL)",
        "Certifications:",
        "- AWS Certified Cloud Practitioner, 2025",
        "Achievements:",
        "- Dean's List 2025",
        "- President, UNSW Computing Society",
        "",
        "WHAT TO GIVE ME",
        "1. The PDF, made with code and checked to be one A4 page, named Liam_Nguyen_Harbourline_Payments_Resume.pdf. Do it now, without asking me questions.",
        "2. Then, in at most 5 short lines: the ad's requirements you covered, and any it asks for that my profile doesn't show, so I can add them myself if they're true.",
        "If you can't create files here, give me the full resume as formatted text instead, ready to paste into a document.",
      ].join("\n"),
    );
  });

  it("cuts the ad to 2,500 characters and leaves out what it doesn't know, never using the sign-in email", () => {
    const prompt = buildTailorPrompt({
      job: { title: "Analyst", company: null, ad: "x".repeat(3_000) },
      user: { name: "" },
      profile: {
        ...PROFILE,
        experience: [{ title: "Tutor", company: null, start: "2024", end: null, highlights: [] }],
        contact: {},
        achievements: [],
        certifications: [],
      },
    });
    const lines = prompt.split("\n");
    assert.ok(lines.includes("Analyst"));
    assert.ok(lines.includes(`Ad: ${"x".repeat(2_500)}`));
    assert.ok(lines.includes("- Tutor (2024 – Present)"));
    assert.ok(lines.some((line) => line.includes(" named Resume.pdf.")));
    assert.ok(!lines.some((line) => line.startsWith("Contact:") || line === "Achievements:" || line === "Certifications:"));
  });

  it("fits a full prompt in the links", () => {
    const prompt = buildTailorPrompt({
      job: { ...JOB, ad: "Build and test REST APIs. ".repeat(100) },
      user: { name: "Liam Nguyen" },
      profile: PROFILE,
    });
    assert.equal(tailorLinks(prompt).prefilled, true);
  });
});

describe("tailorLinks", () => {
  it("puts a prompt up to 16,000 encoded characters in the links", () => {
    const links = tailorLinks("Tailor my resume & more");
    assert.deepEqual(links, {
      chatgpt: "https://chatgpt.com/?q=Tailor%20my%20resume%20%26%20more",
      claude: "https://claude.ai/new?q=Tailor%20my%20resume%20%26%20more",
      prefilled: true,
    });
    assert.equal(tailorLinks("x".repeat(16_000)).prefilled, true);
  });

  it("gives the plain pages for a longer prompt, to paste it there", () => {
    assert.deepEqual(tailorLinks("x".repeat(15_999) + " "), {
      chatgpt: "https://chatgpt.com/",
      claude: "https://claude.ai/new",
      prefilled: false,
    });
  });
});
