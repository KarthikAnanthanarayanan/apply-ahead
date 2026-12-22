import type { EmploymentType, Job, WorkMode } from "../../api/jobs";
import { WORK_MODE_LABELS } from "../../project/features/jobs/jobLabels";

// Filters for hiding jobs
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
  where?: StateCode[];
  mode?: WorkMode[];
  type?: EmploymentType[];
}

export function filterCount(filters: Filters): number {
  return (filters.where?.length ?? 0) + (filters.mode?.length ?? 0) + (filters.type?.length ?? 0);
}

// Should this job be included for these set of filters?
export function passesFilters(job: Job, filters: Filters): boolean {
  const where = filters.where ?? [];
  const mode = filters.mode ?? [];
  const type = filters.type ?? [];
  return (
    (!where.length ||
      job.workMode === "remote" ||
      where.some((code) => new RegExp(`\\b(${code}|${STATE_NAMES[code]})\\b`).test(job.location ?? ""))) &&
    (!mode.length || (!!job.workMode && mode.includes(job.workMode))) &&
    (!type.length || (!!job.employmentType && type.includes(job.employmentType)))
  );
}
