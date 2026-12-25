// Reads a job's work mode (on site, hybrid, remote), job type (full time, casual...) and posting date from its board's fields.
import * as chrono from "chrono-node";
import type { JobBoard } from "../../clients/common/types.js";
import { isRecord, latestDate, records, stringOrNull } from "../../clients/common/http.js";

export const WORK_MODES = ["on_site", "hybrid", "remote"] as const;
export const EMPLOYMENT_TYPES = ["internship", "graduate", "full_time", "part_time", "contract", "casual"] as const;
export type WorkMode = (typeof WORK_MODES)[number];
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export interface JobMetadata {
  workMode: WorkMode | null;
  employmentType: EmploymentType | null;
  postedAt: string | null; // when the employer published the ad, not when we fetched it
}

// Outputs metadata from job based on input fields
export function withMetadata(board: JobBoard, boardData: Record<string, unknown>, postedOnText?: string | null): { metadata: JobMetadata } {
  let workMode: WorkMode | null = null;
  let employment: EmploymentType | null = null;
  let posted: string | null = null;
  let locationText: unknown = null;
  switch (board) {
    case "ashby":
      workMode = workModeFromText(boardData.workplaceType);
      employment = employmentFromText(boardData.employmentType);
      posted = latestDate(boardData.publishedAt);
      locationText = boardData.location;
      break;
    case "bamboohr":
      // BambooHR's location types: 0 in the office, 1 remote, 2 hybrid.
      workMode = ({ "0": "on_site", "1": "remote", "2": "hybrid" } as const)[String(boardData.locationType)] ?? null;
      employment = employmentFromText(boardData.employmentStatusLabel ?? boardData.employmentType);
      break;
    case "greenhouse": {
      // Custom fields each company names itself: { name: "Workplace Type", value: "Hybrid" }.
      const fields = records(boardData.metadata);
      workMode = workModeFromText(fields.find((field) => /^(workplace|location|work) type$/i.test(String(field.name)))?.value);
      employment = employmentFromText(
        fields.find((field) => /^(employment|time|employee|job|contract) type$|^type of contract$/i.test(String(field.name)))?.value,
      );
      posted = latestDate(boardData.first_published);
      locationText = isRecord(boardData.location) ? boardData.location.name : null;
      break;
    }
    case "jobadder": {
      // details: category, sometimes a sub-category, then the location, then the work type ("Casual").
      const details = Array.isArray(boardData.details) ? boardData.details : [];
      if (details.length >= 2) {
        employment = employmentFromText(details.at(-1));
        locationText = details.at(-2);
      }
      posted = latestDate(boardData.date);
      break;
    }
    case "lever":
      workMode = workModeFromText(boardData.workplaceType);
      employment = employmentFromText(isRecord(boardData.categories) ? boardData.categories.commitment : null);
      posted = latestDate(boardData.createdAt);
      break;
    case "oracle":
      workMode = workModeFromText(boardData.workplace_type);
      employment = employmentFromText(boardData.job_schedule);
      posted = latestDate(boardData.posted_date);
      break;
    case "prosple": {
      // Dated when applications open, or when Prosple added it (epoch seconds) for a role not open yet.
      const opened = latestDate(boardData.applicationsOpenDate);
      workMode = workModeFromText(boardData.workMode);
      employment = employmentFromText(
        records(boardData.opportunityTypes)
          .map((type) => type.label)
          .join(" "),
      );
      if (opened && Date.parse(opened) <= Date.now()) posted = opened;
      else posted = latestDate(Number(boardData.created) * 1000);
      break;
    }
    case "rippling": {
      // Each location has its own workplace type: the job has one only when they all agree.
      const modes = new Set(records(boardData.locations).map((place) => workModeFromText(place.workplaceType)));
      if (modes.size === 1) workMode = [...modes][0]!;
      break;
    }
    case "smartrecruiters": {
      // remote and hybrid are flags on the location: a location with both false is on-site.
      const location = isRecord(boardData.location) ? boardData.location : {};
      if (location.remote === true && location.hybrid !== true) workMode = "remote";
      else if (location.hybrid === true && location.remote !== true) workMode = "hybrid";
      else if (location.remote === false && location.hybrid === false) workMode = "on_site";
      employment = employmentFromText(isRecord(boardData.typeOfEmployment) ? boardData.typeOfEmployment.label : null);
      posted = latestDate(boardData.releasedDate);
      break;
    }
    case "teamtailor": {
      const posting = isRecord(boardData._jobposting) ? boardData._jobposting : {};
      if (posting.jobLocationType === "TELECOMMUTE") workMode = "remote";
      employment = employmentFromText(posting.employmentType);
      posted = latestDate(boardData.date_published) ?? latestDate(posting.datePosted);
      break;
    }
    case "workable":
      // telecommuting false doesn't mean on-site: a hybrid job has it false too.
      if (boardData.telecommuting === true) workMode = "remote";
      employment = employmentFromText(boardData.employment_type);
      posted = latestDate(boardData.published_on) ?? latestDate(boardData.created_at);
      break;
    case "workday":
      workMode = workModeFromText(boardData.remoteType);
      employment = employmentFromText(boardData.timeType);
      posted = postedDaysAgo(postedOnText);
      locationText = boardData.locationsText;
      break;
  }

  // Ashby's, Greenhouse's, JobAdder's and Workday's location text can say hybrid or remote: "Remote - Australia".
  const locationMode = workModeFromText(locationText);
  if (workMode === null && locationMode !== "on_site") workMode = locationMode;
  return { metadata: { workMode, employmentType: employment, postedAt: posted } };
}

// "Posted 3 Days Ago" -> that day at midnight UTC. "Posted 30+ Days Ago" is only a bound: null.
export function postedDaysAgo(postedOn: string | null | undefined): string | null {
  if (!postedOn || /\d\s*\+/.test(postedOn)) return null;
  const day = statedDay(postedOn, true);
  return day === null ? null : new Date(day).toISOString();
}

const SYDNEY_DATE = new Intl.DateTimeFormat("sv-SE", { timeZone: "Australia/Sydney" });

export function sydneyDay(at: string | number): number {
  return Date.parse(SYDNEY_DATE.format(new Date(at)));
}

// English dates as written, day first ("03/04/2027" is 3 April), without "yesterday" or "3 days ago".
const DAY_FIRST_DATES = new chrono.Chrono(chrono.en.configuration.createConfiguration(true, true));

// A date is a short phrase: only the start of a longer text is read, as chrono's casual parsing is quadratic (a 1 MB
// text takes seconds).
const MAX_DATE_CHARS = 200;

// The first day in text whose day, month and year are all given ("3 March 2027", "March 3rd, 2027", "03/04/2027"; with
// relative, also "today", "yesterday" and "3 days ago"), as midnight UTC that day; null when there's none.
export function statedDay(text: string, relative = false): number | null {
  const found = (relative ? chrono.en.GB : DAY_FIRST_DATES)
    .parse(text.slice(0, MAX_DATE_CHARS), { instant: new Date(Date.now()), timezone: 0 })
    .find((result) => (["day", "month", "year"] as const).every((part) => result.start.isCertain(part)));
  return found ? found.start.date().setUTCHours(0, 0, 0, 0) : null;
}

// A board's words or codes for a job type: "FULL_TIME" -> full_time. Null when they name none, or two that disagree: "Permanent Part-Time / Casual" -> null.
export function employmentFromText(value: unknown): EmploymentType | null {
  const words = spaced(value);
  if (!words) return null;
  const found = new Set<EmploymentType>();
  if (/\bintern(ship)?s?\b/.test(words)) found.add("internship");
  if (/\bgraduate\b|\bgrad\b/.test(words)) found.add("graduate");
  if (/\bcasual\b/.test(words)) found.add("casual");
  if (/\bpart ?time\b|\bparttime\b/.test(words)) found.add("part_time");
  if (/\bcontract(or|s)?\b|\btemp(orary)?\b|\bfixed ?term\b|\bfreelance\b|\bmax(imum)? term\b|\bshort term\b/.test(words))
    found.add("contract");
  if (/\bfull ?time\b|\bfulltime\b|\bft\b/.test(words)) found.add("full_time");
  // A full-time contract or internship is a contract or internship.
  if (found.size === 2) found.delete("full_time");
  return found.size === 1 ? [...found][0]! : null;
}

// A board's words or codes for where a job is worked: "ON_SITE" -> on_site. "Hybrid or Remote" -> null.
export function workModeFromText(value: unknown): WorkMode | null {
  const words = spaced(value);
  if (!words) return null;
  const found = new Set<WorkMode>();
  if (/\bon ?site\b|\bin office\b|\boffice based\b/.test(words)) found.add("on_site");
  if (/\bhybrid\b/.test(words)) found.add("hybrid");
  if (/\bremote\b|\btelecommute\b|\bwork from home\b|\bwfh\b/.test(words)) found.add("remote");
  return found.size === 1 ? [...found][0]! : null;
}

// "FullTime" -> "full time", "On-Site" -> "on site".
function spaced(value: unknown): string | null {
  const text = stringOrNull(value);
  if (!text) return null;
  return text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_\-/|,;:()]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
