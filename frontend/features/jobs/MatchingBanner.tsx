import { useEffect, useState } from "react";
import { TickIcon } from "../../components/Icons";

export interface MatchingRun {
  running: boolean; // the user's matches are being prepared
  failed: boolean; // preparing them failed on its last attempt
  retry: () => void; // queues their preparation again
}

// The status card under the signed-in headline while the user's matches are being prepared: a pulsing dot and a short
// bar sliding across, as how long it takes isn't known. If preparing them failed, it says so, with a button to try again.
// Once they're ready it says so for five seconds, with how many are in Yours, then fades.
export function MatchingBanner({ run, yours }: { run: MatchingRun; yours: number | null }) {
  const { running, failed, retry } = run;
  const [wasRunning, setWasRunning] = useState(running);
  const [done, setDone] = useState(false);
  if (running !== wasRunning) {
    setWasRunning(running);
    setDone(!running && !failed);
  }
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 5000);
    return () => clearTimeout(timer);
  }, [done]);

  if (done && !running && !failed)
    return (
      <div className="scan" data-state="done" role="status">
        <div className="scan-row">
          <span className="scan-tick" aria-hidden="true">
            <TickIcon />
          </span>
          <span className="scan-msg">Your shortlist is ready, best match first</span>
          {yours !== null && <span className="scan-num">{yours} in Yours</span>}
        </div>
      </div>
    );
  if (!running && !failed) return null;
  const msg = running ? "Preparing your matches" : "We couldn’t prepare your matches. Your profile is saved.";
  // One element throughout, so its status region is in place before a failure is announced.
  return (
    <div className="scan" data-state={running ? "busy" : "failed"}>
      <div className="scan-row">
        {running && <span className="scan-dot" aria-hidden="true" />}
        <span className="scan-msg" aria-hidden="true">
          {msg}
        </span>
        {running ? (
          <span className="scan-num" aria-hidden="true">
            a few seconds
          </span>
        ) : (
          <button type="button" className="ghost sm" onClick={retry}>
            Try again
          </button>
        )}
      </div>
      {running && (
        <div className="scan-bar scan-bar-loop" aria-hidden="true">
          <i />
        </div>
      )}
      <span className="sr" role="status">
        {msg}
      </span>
    </div>
  );
}
