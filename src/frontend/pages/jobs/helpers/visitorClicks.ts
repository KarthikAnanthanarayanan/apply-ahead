import type { Job } from "../../../api/jobs";
import { readStored, writeStored } from "../../auth/helpers/storage";

const KEY = "applyahead:clicked"; // localStorage key for a signed-out user's applied jobs

export type Click = { job: Job; at: string }; // the job, and when they applied

export function readClicks(): Click[] {
  return JSON.parse(readStored("local", KEY) ?? "[]");
}

export function saveClicks(clicks: Click[]): void {
  writeStored("local", KEY, JSON.stringify(clicks));
}
