import {
  CONTACT_FIELDS,
  fetchLatestResume,
  type ConfirmedProfile,
  type Level,
  type ResumeProfile,
  type ResumeStatus,
} from "../../../api/profile";
import { wait } from "../../jobs/helpers/page";
import { currentSession } from "./auth";
import { readStored, writeStored } from "./storage";

// There are 2 types of draft, one from resume (which is gemini) AND one from profile (gemini + user edits) -> this jsut
// offers a unified function to unify all sources into one data structure for displaying

// data structures
export const MAX_ROLES = 5;
export const MAX_SKILLS = 30;
const MAX_ACHIEVEMENTS = 12;
const MAX_CERTIFICATIONS = 8;
export const RESUME_ACCEPT = ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const LEVEL_CHOICES: { label: string; level: Level }[] = [
  { label: "Entry", level: "entry" },
  { label: "Mid", level: "mid" },
  { label: "Senior", level: "senior" },
];
export const EMPTY_PROFILE: ConfirmedProfile = {
  wanted_roles: [],
  level: "entry",
  years_experience: null,
  skills: [],
  education: [],
  experience: [],
  projects: [],
  contact: {},
  achievements: [],
  certifications: [],
};

// just a date conversion function: "2027-07" reads "Jul 2027", "2027" reads "2027".
function monthYear(value: string | null): string {
  if (!value) return "";
  const at = /^(\d{4})(?:-(\d{2}))?$/.exec(value.trim());
  if (!at) return value;
  const month = at[2] ? MONTHS[Number(at[2]) - 1] : undefined;
  return month ? `${month} ${at[1]}` : at[2] ? value : at[1]!;
}

// Shows dates as "Jul 2027" instead of "2027-07"
export function draftFromProfile(profile: ConfirmedProfile): ConfirmedProfile {
  return {
    ...profile,
    experience: profile.experience.map((role) => ({ ...role, start: monthYear(role.start), end: monthYear(role.end) })),
  };
}

// Gemini's resume → draft (cleans the server's response to dsiplay in UI)
export function draftFromResume({ suggested_roles, ...resume }: ResumeProfile): ConfirmedProfile {
  return draftFromProfile({
    ...resume,
    wanted_roles: suggested_roles.slice(0, MAX_ROLES),
    contact: resume.contact ?? {},
    achievements: resume.achievements ?? [],
    certifications: resume.certifications ?? [],
  });
}

// cutting error handling to prevent increase in gemini cost and server overload
export function draftProblem(draft: ConfirmedProfile): string | null {
  const { wanted_roles, skills, achievements, certifications, education } = profileFromDraft(draft);
  const limits: [string, string[], number, number][] = [
    ["roles", wanted_roles, 1, MAX_ROLES],
    ["skills", skills, 0, MAX_SKILLS],
    ["achievements", achievements, 0, MAX_ACHIEVEMENTS],
    ["certifications", certifications, 0, MAX_CERTIFICATIONS],
  ];
  for (const [name, items, min, max] of limits) {
    if (items.length < min) return `Add at least ${min === 1 ? `one ${name.slice(0, -1)}` : `${min} ${name}`} first`;
    if (items.length > max) return `You can have up to ${max} ${name}. Remove ${items.length - max} to save.`;
  }
  const year = education[0]?.graduation_year;
  return year && (year < 1950 || year > 2100) ? "Write the graduation year in full, like 2027." : null;
}

// Compare if info changes so we save
export function draftChanged(draft: ConfirmedProfile, original: ConfirmedProfile): boolean {
  return JSON.stringify(profileFromDraft(draft)) !== JSON.stringify(profileFromDraft(original));
}

// clean user edits before sending it to backend API
export function profileFromDraft(draft: ConfirmedProfile): ConfirmedProfile {
  const [first, ...more] = draft.education;
  const qualification = (first?.qualification ?? "").trim();
  const institution = (first?.institution ?? "").trim();
  const year = first?.graduation_year ?? null;
  const grade = (first?.grade ?? "").trim();
  return {
    wanted_roles: draft.wanted_roles,
    level: draft.level,
    years_experience: draft.years_experience,
    skills: draft.skills,
    education: [
      ...(qualification || institution || year || grade
        ? [
            {
              qualification,
              institution: institution || null,
              graduation_year: year,
              ...(year && first?.graduation_month ? { graduation_month: first.graduation_month } : {}),
              completed: first?.completed ?? true,
              grade: grade || null,
            },
          ]
        : []),
      ...more,
    ],
    experience: draft.experience
      .map((role) => {
        const start = (role.start ?? "").trim();
        const end = (role.end ?? "").trim();
        return {
          title: role.title.trim(),
          company: (role.company ?? "").trim() || null,
          start: start ? readDate(start) : null,
          end: !end || /^(present|current|now)$/i.test(end) ? null : readDate(end),
          highlights: role.highlights.map((point) => point.trim()).filter(Boolean),
        };
      })
      .filter((role) => role.title || role.company || role.start || role.end || role.highlights.length),
    projects: draft.projects
      .map((project) => ({ name: project.name.trim(), description: project.description.trim(), tools: project.tools }))
      .filter((project) => project.name || project.description),
    contact: Object.fromEntries(CONTACT_FIELDS.map((field) => [field, (draft.contact[field] ?? "").trim() || null])),
    achievements: draft.achievements.map((line) => line.trim()).filter(Boolean),
    certifications: draft.certifications.map((line) => line.trim()).filter(Boolean),
  };
}

// One date as typed ("Jul 2027", "July 2027", "07/2027", "2027-07", "2027") into "YYYY-MM" or "YYYY"; as typed if it isn't one.
function readDate(text: string): string {
  const t = text.trim();
  const iso = /^(\d{4})(?:-(\d{1,2}))?$/.exec(t);
  if (iso) return iso[2] ? `${iso[1]}-${iso[2].padStart(2, "0")}` : iso[1]!;
  const slash = /^(\d{1,2})\/(\d{4})$/.exec(t);
  if (slash && Number(slash[1]) >= 1 && Number(slash[1]) <= 12) return `${slash[2]}-${slash[1]!.padStart(2, "0")}`;
  const named = /^([a-z]{3})[a-z]*\.?\s+(\d{4})$/i.exec(t);
  const month = named ? MONTHS.findIndex((m) => m.toLowerCase() === named[1]!.toLowerCase()) : -1;
  if (named && month >= 0) return `${named[2]}-${String(month + 1).padStart(2, "0")}`;
  return t;
}

const KEPT_DRAFT_KEY = "draft";

// half-filled profile kept in the browser: whose it is, and whether they're on the review step
interface KeptDraft {
  userId: string | null;
  draft: ConfirmedProfile;
  reviewing: boolean;
}

// returns the stored draft in storage
export function keptDraft(userId: string | null): KeptDraft | null {
  const kept = readStored<KeptDraft>("session", KEPT_DRAFT_KEY);
  return kept && kept.userId === userId ? { ...kept, draft: { ...EMPTY_PROFILE, ...kept.draft } } : null;
}

// write profile changes -> confirmedProfile to browser storage
export function keepDraft(kept: KeptDraft | null): void {
  writeStored("session", KEPT_DRAFT_KEY, kept && JSON.stringify(kept));
}

// Easy and quick validations before saving resume
export function fileProblem(file: File): string | null {
  if (/\.doc$/i.test(file.name)) return "That’s an older Word file. Save it as .docx or PDF and choose it again.";
  if (!/\.(pdf|docx)$/i.test(file.name) && !RESUME_ACCEPT.split(",").includes(file.type)) return "That file isn’t a PDF or Word document.";
  if (file.size === 0) return "That file is empty. Choose another.";
  if (file.size > 10 * 1024 * 1024) return "That file is over 10 MB. Try a smaller PDF.";
  return null;
}

// Wait for resume to be parsed by continously polling the endpoint
export async function waitForResume(accessToken: string, replaced: () => boolean): Promise<ResumeStatus | null> {
  let missed = 0;
  for (let poll = 0; poll < 120; poll++) {
    await wait(1500);
    if (replaced()) return null;
    const current = await currentSession().catch(() => null);
    const status = await fetchLatestResume(current?.access_token ?? accessToken).catch((err: unknown) => {
      if (++missed === 15) throw err; // missed is for fetching errors 15 in a row NOT iterations
      return null;
    });
    if (status) missed = 0;
    if (status && status.status !== "parsing") return replaced() ? null : status;
  }

  throw new Error("Your resume is still being read. Refresh the page in a minute to see it.");
}
