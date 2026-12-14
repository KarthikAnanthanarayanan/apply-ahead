// Reads a job's work mode (on site, hybrid, remote), job type (full time, casual...) and posting date from its board's fields.
import { DAY_MS, statedDay } from "../../../shared/utils.js";
import type { JobBoard } from "../../clients/common/types.js";
import { isRecord, records } from "../../clients/common/http.js";

// A job's work mode, job type and posting date, from its board's own fields (raw_data). Every fetcher calls withMetadata.
// Unknown stays null: nothing is guessed, and the UI hides a tag without a value.

type WorkMode = "on_site" | "hybrid" | "remote";
type EmploymentType = "internship" | "graduate" | "full_time" | "part_time" | "contract" | "casual";

export interface JobMetadata {
  workMode: WorkMode | null;
  employmentType: EmploymentType | null;
  postedAt: string | null; // when the employer published the ad, not when we fetched it
}

const EARLIEST_POSTING = Date.parse("2000-01-01T00:00:00Z");

// What a fetcher puts on its job: the metadata. Workday's list says "Posted 3 Days Ago" and the fetcher drops it from
// raw_data, so the fetcher passes it as postedOnText.
export function withMetadata(
  board: JobBoard,
  boardData: Record<string, unknown>,
  title: string,
  postedOnText?: string | null,
): { metadata: JobMetadata } {
  let fields: { workMode: WorkMode | null; employment: EmploymentType | null; posted: string | null; locationText: string | null };
  switch (board) {
    case "ashby":
      fields = {
        workMode: workModeFromText(boardData.workplaceType),
        employment: employmentFromText(boardData.employmentType),
        posted: dateText(boardData.publishedAt),
        locationText: text(boardData.location),
      };
      break;
    case "bamboohr":
      fields = {
        // BambooHR's location types: 0 in the office, 1 remote, 2 hybrid.
        workMode: ({ "0": "on_site", "1": "remote", "2": "hybrid" } as const)[String(boardData.locationType)] ?? null,
        employment: employmentFromText(boardData.employmentStatusLabel ?? boardData.employmentType),
        posted: null, // the list gives no dates
        locationText: null,
      };
      break;
    case "greenhouse": {
      // Custom fields each company names itself: "Employment Type", "Time Type", "Workplace Type", "Location Type".
      const meta = records(boardData.metadata).map((entry) => [String(entry.name ?? ""), entry.value] as const);
      fields = {
        workMode: agreedValue(
          meta.filter(([name]) => /^(workplace|location|work|remote) type$/i.test(name)).map(([, value]) => workModeFromText(value)),
        ),
        employment: agreedValue(
          meta
            .filter(([name]) => /^(employment|time|employee|job|contract|employment contract) type$|^type of contract$/i.test(name))
            .map(([, value]) => employmentFromText(value)),
        ),
        posted: dateText(boardData.first_published),
        locationText: isRecord(boardData.location) ? text(boardData.location.name) : null,
      };
      break;
    }
    case "jobadder": {
      // details: category, sometimes a sub-category, then the location, then the work type ("Casual").
      const details = Array.isArray(boardData.details) ? boardData.details : [];
      fields = {
        workMode: null,
        employment: details.length >= 2 ? employmentFromText(details.at(-1)) : null,
        posted: dateText(boardData.date),
        locationText: details.length >= 2 ? text(details.at(-2)) : null,
      };
      break;
    }
    case "lever": {
      const categories = isRecord(boardData.categories) ? boardData.categories : {};
      fields = {
        workMode: workModeFromText(boardData.workplaceType),
        employment: employmentFromText(categories.commitment),
        posted: dateText(boardData.createdAt), // Lever's only date: when the posting was created
        locationText: text(categories.location),
      };
      break;
    }
    case "oracle":
      // JobSchedule ("Full time") comes with the ad, not the listing; WorkplaceType is "Hybrid", "On-site" or blank.
      fields = {
        workMode: workModeFromText(boardData.workplace_type),
        employment: employmentFromText(boardData.job_schedule),
        posted: dateText(boardData.posted_date),
        locationText: text(boardData.location),
      };
      break;
    case "prosple": {
      // Prosple's opportunity types ("Graduate Job", "Internship") and work mode (ON_SITE, HYBRID, REMOTE); its role is
      // dated when applications opened, else (not open yet) when Prosple added it (epoch seconds, as text).
      const opened = dateText(boardData.applicationsOpenDate);
      const places = records(boardData.geoAddresses).map(
        (a) => [a.locality, a.region, a.country].map(text).filter(Boolean).join(", ") || text(a.label),
      );
      fields = {
        workMode: workModeFromText(boardData.workMode),
        employment: employmentFromText(records(boardData.opportunityTypes).map((type) => type.label)),
        posted: opened && Date.parse(opened) <= Date.now() ? opened : dateText(Number(boardData.created) * 1000 || boardData.created),
        locationText: places.filter(Boolean).join("; ") || null,
      };
      break;
    }
    case "rippling": {
      const modes = [...new Set(records(boardData.locations).map((place) => workModeFromText(place.workplaceType)))];
      fields = {
        workMode: modes.length === 1 ? (modes[0] ?? null) : null,
        employment: null, // the list gives no job type
        posted: null, // nor a date
        locationText: null, // each location has its own workplaceType, so its name says nothing more
      };
      break;
    }
    case "smartrecruiters": {
      // SmartRecruiters marks a location remote or hybrid; neither is its on-site.
      const location = isRecord(boardData.location) ? boardData.location : {};
      const known = typeof location.remote === "boolean" && typeof location.hybrid === "boolean";
      const workMode = location.remote === true ? "remote" : location.hybrid === true ? "hybrid" : known ? "on_site" : null;
      fields = {
        workMode: location.remote === true && location.hybrid === true ? null : workMode,
        employment: employmentFromText(isRecord(boardData.typeOfEmployment) ? boardData.typeOfEmployment.label : null),
        posted: dateText(boardData.releasedDate),
        locationText: text(location.fullLocation),
      };
      break;
    }
    case "teamtailor": {
      const posting = isRecord(boardData._jobposting) ? boardData._jobposting : {};
      fields = {
        workMode: posting.jobLocationType === "TELECOMMUTE" ? "remote" : null,
        employment: employmentFromText(posting.employmentType),
        posted: dateText(boardData.date_published) ?? dateText(posting.datePosted),
        locationText: null,
      };
      break;
    }
    case "workable":
      fields = {
        // telecommuting false doesn't say on-site: a hybrid job has it false too.
        workMode: boardData.telecommuting === true ? "remote" : null,
        employment: employmentFromText(boardData.employment_type),
        posted: dateText(boardData.published_on) ?? dateText(boardData.created_at),
        locationText:
          [text(boardData.city), ...records(boardData.locations).map((place) => text(place.city))].filter(Boolean).join("; ") || null,
      };
      break;
    case "workday":
      fields = {
        workMode: workModeFromText(boardData.remoteType),
        employment: employmentFromText(boardData.timeType),
        posted: postedDaysAgo(postedOnText),
        locationText: text(boardData.locationsText),
      };
      break;
  }

  // Location text names a mode only when it says hybrid or remote ("Remote - Australia", "Hybrid - Sydney").
  const locationMode = workModeFromText(fields.locationText);
  const workMode = fields.workMode ?? (locationMode === "on_site" ? null : locationMode);
  // A title says intern or graduate even when the board's type says full-time: "2028 Technology Graduate Program".
  const titleWords = spaced(title) ?? "";
  const titleType = /\bintern(ship)?s?\b/.test(titleWords) ? "internship" : /\bgraduate\b|\bgrads?\b/.test(titleWords) ? "graduate" : null;
  const posted = fields.posted ? Date.parse(fields.posted) : NaN;
  return {
    metadata: {
      workMode,
      employmentType: titleType ?? fields.employment,
      postedAt: Number.isNaN(posted) || posted < EARLIEST_POSTING || posted > Date.now() + DAY_MS ? null : new Date(posted).toISOString(),
    },
  };
}

// "Posted 3 Days Ago" as that day (midnight UTC, as the fetcher dates it). "Posted 30+ Days Ago" is only a bound: null.
export function postedDaysAgo(postedOn: string | null | undefined): string | null {
  if (!postedOn || /\d\s*\+/.test(postedOn)) return null;
  const day = statedDay(postedOn, true);
  return day === null ? null : new Date(day).toISOString();
}

// A board's own words or codes for a job type: "Full-time", "FULL_TIME", "FullTime", "fulltime_permanent",
// "Contract or Temp", "Casual". Null when they name none, or two that disagree ("Permanent Part-Time / Casual").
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
  if (found.size === 2 && found.has("full_time")) found.delete("full_time");
  return found.size === 1 ? [...found][0]! : null;
}

// A board's own words or codes for where a job is worked: "OnSite", "ON_SITE", "onsite", "Hybrid", "TELECOMMUTE".
export function workModeFromText(value: unknown): WorkMode | null {
  const words = spaced(value);
  if (!words) return null;
  const found = new Set<WorkMode>();
  if (/\bon ?site\b|\bin office\b|\boffice based\b/.test(words)) found.add("on_site");
  if (/\bhybrid\b/.test(words)) found.add("hybrid");
  if (/\bremote\b|\btelecommute\b|\bwork from home\b|\bwfh\b/.test(words)) found.add("remote");
  return found.size === 1 ? [...found][0]! : null;
}

// An ISO date, a date-time or epoch milliseconds, as ISO text.
function dateText(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  const raw = text(value);
  if (!raw) return null;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

// Lower-case words: "FullTime" -> "full time", "fulltime_permanent" -> "fulltime permanent", "On-Site" -> "on site".
function spaced(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  return raw
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_\-/|,;:()]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// The one value the entries agree on, ignoring those that name none.
function agreedValue<T>(values: (T | null)[]): T | null {
  const known = [...new Set(values.filter((value): value is T => value !== null))];
  return known.length === 1 ? known[0]! : null;
}

function text(value: unknown): string | null {
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join("; ") || null;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
