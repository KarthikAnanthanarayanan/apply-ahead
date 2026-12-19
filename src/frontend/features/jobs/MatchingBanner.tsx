import { useEffect, useState } from "react";
import { TickIcon } from "../../components/Icons";

// The status card under the signed-in headline while the user's matches are being prepared: a pulsing dot and a short
// bar sliding across, as how long it takes isn't known.
// Once they're ready it says so for five seconds, with how many are in Yours, then fades. With none in Yours it just goes.
export function MatchingBanner({ loading, yours }: { loading: boolean; yours: number | null }) {
  const [wasLoading, setWasLoading] = useState(loading);
  const [done, setDone] = useState(false);
  if (loading !== wasLoading) {
    setWasLoading(loading);
    setDone(!loading);
  }
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 5000);
    return () => clearTimeout(timer);
  }, [done]);

  if (done && !loading && yours !== 0)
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
  if (!loading) return null;
  return (
    <div className="scan" data-state="busy">
      <div className="scan-row">
        <span className="scan-dot" aria-hidden="true" />
        <span className="scan-msg" aria-hidden="true">
          Preparing your matches
        </span>
        <span className="scan-num" aria-hidden="true">
          a few seconds
        </span>
      </div>
      <div className="scan-bar scan-bar-loop" aria-hidden="true">
        <i />
      </div>
      <span className="sr" role="status">
        Preparing your matches
      </span>
    </div>
  );
}
