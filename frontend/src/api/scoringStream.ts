import type { EventSourceMessage } from "eventsource-parser";
import type { Match, MatchCounts } from "./matches";

// GET /matches/stream: the scoring run as server-sent events.

export interface ScoringProgress {
  scored: number; // jobs scored so far
  total: number; // jobs this run scores
  found: number; // matches saved so far
}

export type ScoringEvent =
  | ({ type: "progress" } & ScoringProgress)
  | { type: "matches"; matches: Match[] }
  | { type: "done"; counts: MatchCounts }
  | { type: "failed"; error: string };

export const SCORING_FAILED = "We couldn’t finish scoring your jobs. Save your profile again to try once more.";

// One server-sent event as the run's event, or null for one it doesn't know or whose data isn't a JSON object.
export function scoringEvent({ event, data }: EventSourceMessage): ScoringEvent | null {
  let b: Record<string, unknown> | null = null;
  try {
    b = JSON.parse(data);
  } catch {}
  if (!b || typeof b !== "object") return null;
  if (event === "progress")
    return { type: "progress", scored: Number(b.scored) || 0, total: Number(b.total) || 0, found: Number(b.found) || 0 };
  if (event === "matches" && Array.isArray(b.matches)) return { type: "matches", matches: b.matches as Match[] };
  if (event === "done" && b.counts && typeof b.counts === "object") return { type: "done", counts: b.counts as MatchCounts };
  if (event === "failed") return { type: "failed", error: typeof b.error === "string" && b.error ? b.error : SCORING_FAILED };
  return null;
}
