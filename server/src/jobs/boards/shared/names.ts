import type { AtsJob } from "./http.js";

// Whether a fetch asks its board for the company's name: only discovery (no knownIds) of a board with an Australian
// job. The nightly sync keeps the name discovery gave.
export function wantsCompanyName(jobs: AtsJob[], knownIds?: Set<string>): boolean {
  return !knownIds && jobs.some((job) => job.country !== null);
}
