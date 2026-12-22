// Just the banner that appears whilst matches are being loaded
export function MatchingBanner(props: { loading: boolean }) {
  if (!props.loading) return null;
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
