import {
  CONTACT_FIELDS,
  type ConfirmedProfile,
  type Contact,
  type Education,
  type Level,
  type ProfileProject,
  type ProfileRole,
} from "../../api/profile";
import type { ResumeProfile } from "../../api/resume";

export const MAX_ROLES = 5;
export const MAX_SKILLS = 30; // as the server takes
const MAX_ACHIEVEMENTS = 12;
const MAX_CERTIFICATIONS = 8;
export const RESUME_ACCEPT = ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Entry covers internships and graduate roles; Senior covers leads and managers.
export const LEVEL_CHOICES: { label: string; level: Level }[] = [
  { label: "Entry", level: "entry" },
  { label: "Mid", level: "mid" },
  { label: "Senior", level: "senior" },
];

export interface RoleDraft {
  title: string;
  company: string;
  dates: string; // "Jul 2026 – Present"
  points: string[];
}

export interface Draft {
  roles: string[];
  level: Level;
  yearsExperience: number | null; // from the resume, not on the page, saved with the profile for matching
  skills: string[];
  institution: string;
  degree: string; // the qualification
  gradYear: string;
  gradMonth: number | null; // 1-12, kept from the resume as it is
  completed: boolean; // false: the year is when they expect to finish
  grade: string; // "WAM 95.40"
  moreEducation: Education[]; // entries after the first, kept as they are
  experience: RoleDraft[];
  projects: { name: string; desc: string; tools: string[] }[];
  contact: Record<(typeof CONTACT_FIELDS)[number], string>;
  achievements: string[]; // one per line as typed
  certifications: string[]; // one per line as typed
}

export const blankDraft: Draft = {
  roles: [],
  level: "entry",
  yearsExperience: null,
  skills: [],
  institution: "",
  degree: "",
  gradYear: "",
  gradMonth: null,
  completed: true,
  grade: "",
  moreEducation: [],
  experience: [],
  projects: [],
  contact: { name: "", phone: "", email: "", location: "", linkedin: "", github: "", website: "" },
  achievements: [],
  certifications: [],
};

function details(
  education: Education[],
  experience: ProfileRole[],
  projects: ProfileProject[],
  contact: Contact = {},
  achievements: string[] = [],
  certifications: string[] = [],
) {
  const [first, ...more] = education;
  return {
    degree: first?.qualification ?? "",
    institution: first?.institution ?? "",
    gradYear: first?.graduation_year ? String(first.graduation_year) : "",
    gradMonth: first?.graduation_month ?? null,
    completed: first?.completed ?? true,
    grade: first?.grade ?? "",
    moreEducation: more,
    contact: { ...blankDraft.contact, ...Object.fromEntries(CONTACT_FIELDS.map((field) => [field, contact[field] ?? ""])) },
    achievements,
    certifications,
    experience: experience.map((role) => ({
      title: role.title,
      company: role.company ?? "",
      // "Jul 2026 – Present": the role's dates as the page shows them.
      dates: role.start ? `${monthYear(role.start)} – ${role.end ? monthYear(role.end) : "Present"}` : monthYear(role.end),
      points: role.highlights,
    })),
    // One description box per project: the name leads it, as on a resume.
    projects: projects.map((project) => {
      const named = project.name && !project.description.toLowerCase().startsWith(project.name.toLowerCase());
      return {
        name: project.name,
        desc: named || !project.name ? `${project.name}: ${project.description}` : project.description,
        tools: project.tools,
      };
    }),
  };
}

// "2026-07" reads "Jul 2026", "2026" reads "2026".
function monthYear(value: string | null): string {
  if (!value) return "";
  const at = /^(\d{4})(?:-(\d{2}))?$/.exec(value.trim());
  if (!at) return value;
  const month = at[2] ? MONTHS[Number(at[2]) - 1] : undefined;
  return month ? `${month} ${at[1]}` : at[2] ? value : at[1]!;
}

export function draftFromProfile(profile: ConfirmedProfile): Draft {
  return {
    roles: profile.wanted_roles,
    level: profile.level,
    yearsExperience: profile.years_experience,
    skills: profile.skills,
    ...details(profile.education, profile.experience, profile.projects, profile.contact, profile.achievements, profile.certifications),
  };
}

export function draftFromResume(resume: ResumeProfile): Draft {
  return {
    roles: resume.suggested_roles.slice(0, MAX_ROLES),
    level: resume.level,
    yearsExperience: resume.years_experience,
    skills: resume.skills,
    ...details(resume.education, resume.experience, resume.projects, resume.contact, resume.achievements, resume.certifications),
  };
}

export function draftProblem(draft: Draft): string | null {
  const { achievements, certifications, education } = profileFromDraft(draft);
  const extraAchievements = achievements!.length - MAX_ACHIEVEMENTS;
  if (extraAchievements > 0) return `You can have up to ${MAX_ACHIEVEMENTS} achievements. Remove ${extraAchievements} to save.`;
  const extraCertifications = certifications!.length - MAX_CERTIFICATIONS;
  if (extraCertifications > 0) return `You can have up to ${MAX_CERTIFICATIONS} certifications. Remove ${extraCertifications} to save.`;
  const year = education![0]?.graduation_year;
  return year && (year < 1950 || year > 2100) ? "Write the graduation year in full, like 2026." : null;
}

// Compares what each would save, so blank rows and spacing don't count as a change.
export function draftChanged(draft: Draft, original: Draft): boolean {
  return JSON.stringify(profileFromDraft(draft)) !== JSON.stringify(profileFromDraft(original));
}

export function profileFromDraft(draft: Draft): ConfirmedProfile {
  const qualification = draft.degree.trim();
  const institution = draft.institution.trim();
  const year = Number(draft.gradYear);
  const grade = draft.grade.trim();
  return {
    wanted_roles: draft.roles,
    level: draft.level,
    years_experience: draft.yearsExperience,
    skills: draft.skills,
    education: [
      ...(qualification || institution || year || grade
        ? [
            {
              qualification,
              institution: institution || null,
              graduation_year: year || null,
              ...(year && draft.gradMonth ? { graduation_month: draft.gradMonth } : {}),
              completed: draft.completed,
              grade: grade || null,
            },
          ]
        : []),
      ...draft.moreEducation,
    ],
    experience: draft.experience
      .map((role) => {
        // "Feb 2024 – Present" back into start and end; an empty or "Present" end is the current role.
        const dates = role.dates
          .replace(/(\d{4})\s*-\s*(?=[a-z]|\d{4}|(?:1[3-9]|[2-9]\d)$)/gi, "$1 – ")
          .split(/\s+(?:[–—-]|to)\s+|\s*[–—]\s*/i)
          .map((part) => part.trim());
        const [start = "", ...rest] = dates.length === 1 ? ["", ...dates] : dates;
        const end = rest.join(" – ");
        return {
          title: role.title.trim(),
          company: role.company.trim() || null,
          start: start ? readDate(start) : null,
          end: !end || /^(present|current|now)$/i.test(end) ? null : readDate(end),
          highlights: role.points.map((point) => point.trim()).filter(Boolean),
        };
      })
      .filter((role) => role.title || role.company || role.start || role.end || role.highlights.length),
    projects: draft.projects
      .map((project) => {
        const description = project.desc.trim().replace(/^:\s*/, "");
        const lead = /^([^:]{1,60}):(?:\s|$)/.exec(project.desc.trim());
        return { name: lead ? lead[1]!.trim() : project.name, description, tools: project.tools };
      })
      .filter((project) => project.description),
    contact: Object.fromEntries(CONTACT_FIELDS.map((field) => [field, draft.contact[field].trim() || null])),
    achievements: draft.achievements.map((line) => line.trim()).filter(Boolean),
    certifications: draft.certifications.map((line) => line.trim()).filter(Boolean),
  };
}

// One date as typed ("Jul 2026", "July 2026", "07/2026", "2026-07", "2026") into "YYYY-MM" or "YYYY"; as typed if it isn't one.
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
