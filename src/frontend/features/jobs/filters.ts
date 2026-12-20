import type { EmploymentType, Job, WorkMode } from "../../api/jobs";
import { WORK_MODE_LABELS } from "../../project/features/jobs/jobLabels";

// Filters only hide jobs: they never change a score, since where or how someone works is their call, not the match's.
// They aren't saved: a reload starts with none on.
export const STATE_CODES = ["NSW", "VIC", "QLD", "SA", "WA", "TAS", "ACT", "NT"] as const;
type StateCode = (typeof STATE_CODES)[number];
const STATE_NAMES: Record<StateCode, string> = {
  NSW: "New South Wales",
  VIC: "Victoria",
  QLD: "Queensland",
  SA: "South Australia",
  WA: "Western Australia",
  TAS: "Tasmania",
  ACT: "Australian Capital Territory",
  NT: "Northern Territory",
};
export const WORK_MODES = Object.keys(WORK_MODE_LABELS) as WorkMode[];
export const EMPLOYMENT_TYPES: EmploymentType[] = ["full_time", "part_time", "casual", "contract", "internship", "graduate"];

export interface Filters {
  where: StateCode[];
  mode: WorkMode[];
  type: EmploymentType[];
}

export const NO_FILTERS: Filters = { where: [], mode: [], type: [] };

export function filterCount(filters: Filters): number {
  return filters.where.length + filters.mode.length + filters.type.length;
}

// The same filters always give the same key, whatever order they were picked in.
export function filterKey(filters: Filters): string {
  return [filters.where, filters.mode, filters.type].map((values) => [...values].sort().join(",")).join(";");
}

// The rule the server's job_passes uses too: any value within a group, every group across them. A remote job passes
// every location, since it can be done from anywhere; otherwise the job's location names the state, by its code
// ("Sydney NSW") or in full when it names no town ("Queensland").
export function passesFilters(job: Job, filters: Filters): boolean {
  const { where, mode, type } = filters;
  return (
    (!where.length ||
      job.workMode === "remote" ||
      where.some((code) => new RegExp(`\\b(${code}|${STATE_NAMES[code]})\\b`).test(job.location ?? ""))) &&
    (!mode.length || (!!job.workMode && mode.includes(job.workMode))) &&
    (!type.length || (!!job.employmentType && type.includes(job.employmentType)))
  );
}
