import { describe, expect, it } from "vitest";
import type { ConfirmedProfile } from "../../../../api/profile";
import { draftChanged, draftFromProfile, profileFromDraft } from "../../../../features/profile/draft";

const saved: ConfirmedProfile = {
  wanted_roles: ["Registered Nurse"],
  level: "entry",
  years_experience: 2,
  skills: ["Wound care", "Medication administration"],
  education: [
    {
      qualification: "Bachelor of Nursing",
      institution: "Western Sydney University",
      graduation_year: 2026,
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

describe("profile draft", () => {
  it("shows a saved profile in the page's fields", () => {
    const draft = draftFromProfile(saved);
    expect(draft.level).toBe("entry");
    expect([draft.degree, draft.institution, draft.gradYear, draft.completed]).toEqual([
      "Bachelor of Nursing",
      "Western Sydney University",
      "2026",
      false,
    ]);
    expect(draft.moreEducation).toEqual([saved.education![1]]);
    expect(draft.experience.map((role) => role.dates)).toEqual(["Jul 2025 – Oct 2025", "Feb 2023 – Present"]);
    expect(draft.projects[0]!.desc).toBe("Falls prevention audit: Reviewed falls risk checks on a 30-bed wing.");
  });

  it("sends back what it was given when nothing changed", () => {
    const sent = profileFromDraft(draftFromProfile(saved));
    expect([sent.years_experience, sent.skills]).toEqual([saved.years_experience, saved.skills]);
    expect(sent.education).toEqual(saved.education);
    expect(sent.experience).toEqual(saved.experience);
    expect([sent.contact, sent.achievements, sent.certifications]).toEqual([saved.contact, saved.achievements, saved.certifications]);
    expect(sent.projects).toEqual([
      {
        name: "Falls prevention audit",
        description: "Falls prevention audit: Reviewed falls risk checks on a 30-bed wing.",
        tools: ["Clinical audit"],
      },
    ]);
  });

  it("drops blank roles, points and projects", () => {
    const draft = draftFromProfile(saved);
    const sent = profileFromDraft({
      ...draft,
      experience: [...draft.experience, { title: "", company: "", dates: "", points: [] }],
      projects: [...draft.projects, { name: "", desc: "  ", tools: [] }],
    });
    expect(sent.experience).toHaveLength(2);
    expect(sent.projects).toHaveLength(1);
  });

  it("keeps a role with only dates or points, and a project with a title or a description on its own as typed", () => {
    const draft = draftFromProfile(saved);
    const sent = profileFromDraft({
      ...draft,
      experience: [
        { title: "", company: "", dates: "2021 – 2022", points: [] },
        { title: "", company: "", dates: "", points: ["Led a crew"] },
      ],
      projects: [
        { name: "", desc: ": https://github.com/me/x", tools: [] },
        { name: "Old title", desc: "Solar monitor: ", tools: [] },
        { name: "", desc: ": ", tools: [] },
      ],
    });
    expect(sent.experience).toHaveLength(2);
    expect(sent.projects.map(({ name, description }) => [name, description])).toEqual([
      ["", "https://github.com/me/x"],
      ["Solar monitor", "Solar monitor:"],
    ]);
    expect(profileFromDraft(draftFromProfile(sent)).projects).toEqual(sent.projects);
  });

  it("notices changes but not blank rows or spacing", () => {
    const draft = draftFromProfile(saved);
    expect(draftChanged(draft, draftFromProfile(saved))).toBe(false);
    expect(draftChanged({ ...draft, projects: [...draft.projects, { name: "", desc: "", tools: [] }] }, draft)).toBe(false);
    expect(draftChanged({ ...draft, gradYear: "2027" }, draft)).toBe(true);
    expect(draftChanged({ ...draft, level: "mid" }, draft)).toBe(true);
  });
});

const role = (start: string | null, end: string | null) => ({ title: "Nurse", company: null, start, end, highlights: [] });

describe("education and dates", () => {
  it("writes the first education back as its parts, leaving out an empty one", () => {
    const draft = draftFromProfile(saved);
    expect(
      profileFromDraft({ ...draft, degree: "Bachelor of Accounting", institution: " ", gradYear: "2021", completed: true }).education![0],
    ).toEqual({
      qualification: "Bachelor of Accounting",
      institution: null,
      graduation_year: 2021,
      completed: true,
      grade: "Credit average",
    });
    expect(profileFromDraft({ ...draft, degree: "", institution: "", gradYear: "", grade: "", moreEducation: [] }).education).toEqual([]);
  });

  it("shows dates as month and year, with Present for the current role", () => {
    const draft = draftFromProfile({
      ...saved,
      experience: [role("2026-07", null), role("2019", "2021-12"), role(null, "2026"), role(null, null)],
    });
    expect(draft.experience.map((r) => r.dates)).toEqual(["Jul 2026 – Present", "2019 – Dec 2021", "2026", ""]);
  });

  it("reads typed dates back into YYYY-MM or YYYY, with Present as the current role", () => {
    const dates = ["Feb 2024 – present", "January 2017 - Jun 2021", "03/2020 – 2022", ""];
    const sent = profileFromDraft({
      ...draftFromProfile(saved),
      experience: dates.map((d) => ({ title: "Nurse", company: "", dates: d, points: [] })),
    });
    expect(sent.experience!.map(({ start, end }) => ({ start, end }))).toEqual([
      { start: "2024-02", end: null },
      { start: "2017-01", end: "2021-06" },
      { start: "2020-03", end: "2022" },
      { start: null, end: null },
    ]);
  });

  it("keeps every date as typed: with no spaces, with to, on its own, or one it can't read", () => {
    const typed = ["2021-2023", "Feb 2024-Jul 2025", "2021 to 2023", "Feb 2024 -present", "2023", "2021-07 - 2022-03", "Summer 2022"];
    const sent = profileFromDraft({
      ...draftFromProfile(saved),
      experience: typed.map((d) => ({ title: "Nurse", company: "", dates: d, points: [] })),
    });
    expect(draftFromProfile(sent).experience.map((r) => r.dates)).toEqual([
      "2021 – 2023",
      "Feb 2024 – Jul 2025",
      "2021 – 2023",
      "Feb 2024 – Present",
      "2023",
      "Jul 2021 – Mar 2022",
      "Summer 2022",
    ]);
    expect(profileFromDraft(draftFromProfile(sent)).experience).toEqual(sent.experience);
  });

  it("keeps a short end year, and everything in a date with more than two parts", () => {
    const typed = ["2021-22", "Dec 2022 – Feb 2023, Dec 2023 – Feb 2024"];
    const sent = profileFromDraft({
      ...draftFromProfile(saved),
      experience: typed.map((d) => ({ title: "Nurse", company: "", dates: d, points: [] })),
    });
    expect(draftFromProfile(sent).experience.map((r) => r.dates)).toEqual(["2021 – 22", typed[1]]);
    const fromResume = draftFromProfile({ ...saved, experience: [role("2021-22", "2023")] });
    expect(fromResume.experience[0]!.dates).toBe("2021-22 – 2023");
  });
});
