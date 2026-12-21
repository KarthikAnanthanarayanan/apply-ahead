import type { Job } from "../../api/jobs";
import { readStored, writeStored } from "../../lib/storage";

const KEY = "applyahead:clicked";

// Most recently clicked first.
export function visitorClicks() {
  return Object.values(read()).sort((a, b) => b.at.localeCompare(a.at));
}

// Puts a job in the list, applied at `at`, or takes it out (null).
export function saveVisitorClick(job: Job, at: string | null): boolean {
  const clicks = read();
  if (at) clicks[job.jobId] = { at, job };
  else delete clicks[job.jobId];
  writeStored("local", KEY, Object.keys(clicks).length ? JSON.stringify(clicks) : null);
  return !!read()[job.jobId] === !!at;
}

// A visitor's Applied list lives on their device: each job they moved there with Apply, and when.
function read(): Record<string, { at: string; job: Job }> {
  try {
    return (JSON.parse(readStored("local", KEY) ?? "{}") ?? {}) as Record<string, { at: string; job: Job }>;
  } catch {
    return {};
  }
}
