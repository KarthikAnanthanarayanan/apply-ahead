import type { EventSourceMessage } from "eventsource-parser";
import type { Match, MatchCounts } from "./matches";

// GET /matches/stream: the scoring run as server-sent events.

export interface ScoringProgress {
  scored: number; // jobs scored so far
  total: number; // jobs this run scores
  found: number; // matches saved so far
}

type ScoringEvent =
  | ({ type: "progress" } & ScoringProgress)
  | { type: "matches"; matches: Match[] }
  | { type: "done"; counts: MatchCounts }
  | { type: "failed"; error: string };

export const SCORING_FAILED = "We couldn’t finish scoring your jobs. Save your profile again to try once more.";

// One server-sent event as the run's event, or null for one it doesn't know or whose data isn't a JSON object.
export function scoringEvent({ event, data }: EventSourceMessage): ScoringEvent | null {
  let payload: Record<string, unknown> | null = null;
  try {
    payload = JSON.parse(data);
  } catch {}
  if (!payload || typeof payload !== "object") return null;
  if (event === "progress")
    return { type: "progress", scored: Number(payload.scored) || 0, total: Number(payload.total) || 0, found: Number(payload.found) || 0 };
  if (event === "matches" && Array.isArray(payload.matches)) return { type: "matches", matches: payload.matches as Match[] };
  if (event === "done" && payload.counts && typeof payload.counts === "object")
    return { type: "done", counts: payload.counts as MatchCounts };
  if (event === "failed")
    return { type: "failed", error: typeof payload.error === "string" && payload.error ? payload.error : SCORING_FAILED };
  return null;
}
