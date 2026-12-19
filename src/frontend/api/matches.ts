import type { Job } from "./jobs";

export interface Match extends Job {
  matchScore: number | null; // 0-100; null for a More roles job applied to before it was scored
  appliedAt: string | null;
}

export interface MatchCounts {
  yours: number;
  more: number;
  applied: number;
}

// GET /jobs/preparation: asked apart from the lists.
export interface MatchPreparation {
  preparing: boolean; // the user's matches are being prepared (a prepare-matches job isn't finished)
  failed: boolean; // preparing them failed on its last attempt
}

// A scored match: it has a ring and belongs in Yours. A More roles job saved to Applied before it was scored is a match
// with no score, and goes back to More roles like any job.
export function isMatch(job: Job | Match): job is Match & { matchScore: number } {
  return "matchScore" in job && job.matchScore !== null;
}
