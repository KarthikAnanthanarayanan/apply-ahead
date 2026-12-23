import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfirmedProfile } from "../../../api/profile";
import { searchBeforeSignIn } from "../helpers/auth";
import {
  draftChanged,
  draftFromProfile,
  draftFromResume,
  draftProblem,
  EMPTY_PROFILE,
  keptDraft,
  profileFromDraft,
  waitForResume,
} from "../helpers/draft";
import { readClicks } from "../helpers/storage";

const saved: ConfirmedProfile = {
  wanted_roles: ["Registered Nurse"],
  level: "entry",
  years_experience: 2,
  skills: ["Wound care", "Medication administration"],
  education: [
    {
      qualification: "Bachelor of Nursing",
      institution: "Western Sydney University",
      graduation_year: 2027,
      completed: false,
      grade: "Credit average",
    },
    { qualification: "Certificate III in Individual Support", institution: "TAFE NSW", graduation_year: 2022, completed: true },
  ],
  experience: [
    {
      title: "Student Nurse, Surgical Ward",
      company: "Westmead Hospital",
      start: "2025-07",
      end: "2025-10",
      highlights: ["Cared for up to 5 post-operative patients a shift"],
    },
    { title: "Assistant in Nursing", company: "Bupa Aged Care Penrith", start: "2023-02", end: null, highlights: [] },
  ],
  projects: [{ name: "Falls prevention audit", description: "Reviewed falls risk checks on a 30-bed wing.", tools: ["Clinical audit"] }],
  contact: {
    name: "Priya Sharma",
    phone: "0412 345 678",
    email: null,
    location: "Penrith NSW",
    linkedin: null,
    github: null,
    website: null,
  },
  achievements: ["Dean's Merit List 2025"],
  certifications: ["Basic Life Support certificate, 2024"],
};

const role = (start: string | null, end: string | null) => ({ title: "Nurse", company: null, start, end, highlights: [] });

describe("profile draft", () => {
  it("shows a saved profile in the page's fields, with dates as month and year", () => {
    const draft = draftFromProfile(saved);
    expect(draft.education).toEqual(saved.education);
    expect(draft.experience.map((r) => [r.start, r.end])).toEqual([
      ["Jul 2025", "Oct 2025"],
      ["Feb 2023", ""],
    ]);
    expect(draft.projects).toEqual(saved.projects);
  });

  it("sends back what it was given when nothing changed", () => {
    expect(profileFromDraft(draftFromProfile(saved))).toEqual(saved);
  });

  it("drops blank roles, highlights and projects", () => {
    const draft = draftFromProfile(saved);
    const sent = profileFromDraft({
      ...draft,
      experience: [...draft.experience, { title: " ", company: "", start: "", end: "", highlights: ["", " "] }],
      projects: [...draft.projects, { name: "", description: "  ", tools: [] }],
    });
    expect(sent.experience).toEqual(saved.experience);
    expect(sent.projects).toEqual(saved.projects);
  });

  it("keeps a role with only a start or highlights, and a project with only a name or a description", () => {
    const sent = profileFromDraft({
      ...draftFromProfile(saved),
      experience: [
        { title: "", company: null, start: "2021", end: null, highlights: [] },
        { title: "", company: null, start: null, end: null, highlights: [" Led a crew "] },
      ],
      projects: [
        { name: "", description: "https://github.com/me/x", tools: [] },
        { name: " Solar monitor ", description: "", tools: [] },
      ],
    });
    expect(sent.experience.map((r) => [r.start, r.highlights])).toEqual([
      ["2021", []],
      [null, ["Led a crew"]],
    ]);
    expect(sent.projects.map((p) => [p.name, p.description])).toEqual([
      ["", "https://github.com/me/x"],
      ["Solar monitor", ""],
    ]);
  });

  it("notices changes but not blank rows or spacing", () => {
    const draft = draftFromProfile(saved);
    expect(draftChanged(draft, draftFromProfile(saved))).toBe(false);
    expect(draftChanged({ ...draft, projects: [...draft.projects, { name: "", description: "", tools: [] }] }, draft)).toBe(false);
    expect(draftChanged({ ...draft, achievements: [" Dean's Merit List 2025 "] }, draft)).toBe(false);
    expect(draftChanged({ ...draft, education: [{ ...draft.education[0]!, graduation_year: 2027 }] }, draft)).toBe(true);
    expect(draftChanged({ ...draft, level: "mid" }, draft)).toBe(true);
  });

  it("fills a resume's missing lists and keeps at most five roles", () => {
    const draft = draftFromResume({
      level: "mid",
      suggested_roles: ["a", "b", "c", "d", "e", "f"],
      years_experience: null,
      skills: [],
      experience: [role("2027-07", null)],
      education: [],
      projects: [],
    });
    expect(draft.wanted_roles).toEqual(["a", "b", "c", "d", "e"]);
    expect([draft.contact, draft.achievements, draft.certifications]).toEqual([{}, [], []]);
    expect(draft.experience[0]).toMatchObject({ start: "Jul 2027", end: "" });
  });

  it("names the first problem that stops a save", () => {
    const draft = draftFromProfile(saved);
    expect(draftProblem(draft)).toBeNull();
    expect(draftProblem({ ...draft, achievements: Array.from({ length: 13 }, (_, i) => `Award ${i}`) })).toBe(
      "You can have up to 12 achievements. Remove 1 to save.",
    );
    const many = (count: number) => Array.from({ length: count }, (_, i) => `Item ${i}`);
    expect(draftProblem({ ...draft, wanted_roles: many(5), skills: many(30) })).toBeNull();
    expect(draftProblem({ ...draft, wanted_roles: [] })).toBe("Add at least one role first");
    expect(draftProblem({ ...draft, skills: [], achievements: [], certifications: [] })).toBeNull();
    expect(draftProblem({ ...draft, wanted_roles: many(6) })).toBe("You can have up to 5 roles. Remove 1 to save.");
    expect(draftProblem({ ...draft, skills: many(32) })).toBe("You can have up to 30 skills. Remove 2 to save.");
    expect(draftProblem({ ...draft, certifications: many(9) })).toBe("You can have up to 8 certifications. Remove 1 to save.");
    expect(draftProblem({ ...draft, education: [{ ...draft.education[0]!, graduation_year: 26 }] })).toBe(
      "Write the graduation year in full, like 2027.",
    );
  });
});

describe("what the browser saved", () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("is ignored when it's damaged, so the page still opens", () => {
    localStorage.setItem("applyahead:clicked", "{not json");
    sessionStorage.setItem("draft", "{not json");
    sessionStorage.setItem("signInReturn", "{not json");
    expect(readClicks()).toEqual([]);
    expect(keptDraft(null)).toBeNull();
    expect(searchBeforeSignIn()).toBeNull();
  });

  it("keeps the applied jobs that can be read, and fills in what a draft is missing", () => {
    localStorage.setItem("applyahead:clicked", '[null, {"job":{"jobId":"1"},"at":"2027-12-01"}]');
    sessionStorage.setItem("draft", '{"userId":null,"draft":{"wanted_roles":["Nurse"]},"reviewing":false}');
    expect(readClicks().map((click) => click.job.jobId)).toEqual(["1"]);
    expect(keptDraft(null)?.draft).toEqual({ ...EMPTY_PROFILE, wanted_roles: ["Nurse"] });
    expect(keptDraft("someone-else")).toBeNull();
  });
});

describe("education and dates", () => {
  it("writes the first education back trimmed, leaving out an empty one", () => {
    const draft = draftFromProfile(saved);
    const first = { qualification: " Bachelor of Accounting ", institution: " ", graduation_year: 2021, completed: true, grade: "" };
    expect(profileFromDraft({ ...draft, education: [first] }).education).toEqual([
      { qualification: "Bachelor of Accounting", institution: null, graduation_year: 2021, completed: true, grade: null },
    ]);
    const blank = { qualification: "", institution: null, graduation_year: null, completed: true, grade: null };
    expect(profileFromDraft({ ...draft, education: [blank, saved.education[1]!] }).education).toEqual([saved.education[1]]);
  });

  it("keeps the graduation month only while there is a year", () => {
    const first = { ...saved.education[0]!, graduation_month: 11 };
    expect(profileFromDraft({ ...saved, education: [first] }).education[0]!.graduation_month).toBe(11);
    expect(profileFromDraft({ ...saved, education: [{ ...first, graduation_year: null }] }).education[0]).not.toHaveProperty(
      "graduation_month",
    );
  });

  it("shows dates as month and year, and a date it can't read as it is", () => {
    const draft = draftFromProfile({
      ...saved,
      experience: [role("2027-07", null), role("2019", "2021-12"), role(null, "2027"), role("2021-22", "Summer 2023")],
    });
    expect(draft.experience.map((r) => [r.start, r.end])).toEqual([
      ["Jul 2027", ""],
      ["2019", "Dec 2021"],
      ["", "2027"],
      ["2021-22", "Summer 2023"],
    ]);
  });

  it("reads a typed Start and End into YYYY-MM or YYYY, with a blank or present End as the current role", () => {
    const typed: [string, string][] = [
      ["Feb 2024", "present"],
      ["January 2017", "Jun 2021"],
      [" 03/2020 ", "2022"],
      ["2021-7", "Current"],
      ["Sept. 2019", "now"],
      ["Summer 2022", ""],
      ["", ""],
    ];
    const sent = profileFromDraft({
      ...saved,
      experience: typed.map(([start, end]) => role(start, end)),
    });
    expect(sent.experience.map((r) => [r.start, r.end])).toEqual([
      ["2024-02", null],
      ["2017-01", "2021-06"],
      ["2020-03", "2022"],
      ["2021-07", null],
      ["2019-09", null],
      ["Summer 2022", null],
      [null, null],
    ]);
    expect(profileFromDraft(draftFromProfile(sent)).experience).toEqual(sent.experience);
  });
});

describe("waiting for a resume", () => {
  it("never says a resume failed while it's still being read", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", async () => Response.json({ status: "parsing", profile: null }));
    const waited = waitForResume("token", () => false).catch((err: Error) => err.message);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(await waited).toBe("Your resume is still being read. Refresh the page in a minute to see it.");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
