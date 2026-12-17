export interface MatchingRun {
  running: boolean; // the user's matches are being prepared
  failed: boolean; // preparing them failed on its last attempt
  retry: () => void; // queues their preparation again
}

// The status card under the signed-in headline while the user's matches are being prepared: a pulsing dot. If preparing
// them failed, it says so, with a button to try again.
export function MatchingBanner({ run }: { run: MatchingRun }) {
  const { running, failed, retry } = run;
  if (!running && !failed) return null;
  const msg = running ? "Preparing your matches" : "We couldn't prepare your matches";
  // One element throughout, so its status region is in place before a failure is announced.
  return (
    <div className="scan" data-state={running ? "busy" : "failed"}>
      <div className="scan-row">
        {running && <span className="scan-dot" aria-hidden="true" />}
        <span className="scan-msg" aria-hidden="true">
          {msg}
        </span>
        {!running && (
          <button type="button" className="ghost" onClick={retry}>
            Try again
          </button>
        )}
      </div>
      <span className="sr" role="status">
        {msg}
      </span>
    </div>
  );
}
