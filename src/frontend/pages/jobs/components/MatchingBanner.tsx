import { useEffect, useState } from "react";
import { TickIcon } from "./Icons";

// Just the banner that appears whilst matches are being loaded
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
      <div className="scan" data-state="done">
        <div className="scan-row">
          <span className="scan-tick">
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
        <span className="scan-dot" />
        <span className="scan-msg">Loading your matches</span>
        <span className="scan-num">a few seconds</span>
      </div>
      <div className="scan-bar scan-bar-loop">
        <i />
      </div>
    </div>
  );
}
