import type { EventSourceMessage } from "eventsource-parser";
import type { Match, MatchCounts } from "./matches";

// GET /jobs/stream: the scoring run as server-sent events.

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

// One server-sent event as the run's event, or null for one it doesn't know.
export function scoringEvent({ event, data }: EventSourceMessage): ScoringEvent | null {
  if (event !== "progress" && event !== "matches" && event !== "done" && event !== "failed") return null;
  return { type: event, ...JSON.parse(data) } as ScoringEvent;
}
