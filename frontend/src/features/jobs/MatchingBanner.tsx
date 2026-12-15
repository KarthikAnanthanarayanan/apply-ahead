import { TickIcon } from "../../components/Icons";
import { countFormatter } from "../../lib/format";

export interface MatchingRun {
  running: boolean;
  finished: number | null; // just finished: the jobs now in Yours
}

// The status card under the signed-in headline while the profile's save scores the jobs: a pulsing dot. When it
// finishes it turns green with the jobs in Yours, then fades.
export function MatchingBanner({ run }: { run: MatchingRun }) {
  const { running, finished } = run;
  if (!running && finished === null) return null;
  const done = running
    ? null
    : finished
      ? { msg: "Your shortlist is ready, best match first", num: `${countFormatter(finished)} in Yours` }
      : { msg: "Matching finished. Widen the roles on your profile to see more matches.", num: null };
  // One element from start to finish, so its status region is in place before the totals are announced.
  return (
    <div className="scan" data-state={done ? "done" : "busy"}>
      <div className="scan-row" aria-hidden="true">
        {done ? (
          <span className="scan-tick">
            <TickIcon />
          </span>
        ) : (
          <span className="scan-dot" />
        )}
        <span className="scan-msg">{done ? done.msg : "Matching you to jobs"}</span>
        {done?.num && <span className="scan-num">{done.num}</span>}
      </div>
      <span className="sr" role="status">
        {done ? (done.num ? `${done.msg}. ${done.num}.` : done.msg) : "Matching you to jobs"}
      </span>
    </div>
  );
}
