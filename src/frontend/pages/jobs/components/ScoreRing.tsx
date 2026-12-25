import { useEffect, useRef, useState } from "react";

const CIRCUMFERENCE = 188.5;
const sweptRings = new Set<string>();

// A scored job's ring: 52px, brand (blue).
export function ScoreRing(props: { jobId: string; score: number }) {
  const ring = useRef<HTMLSpanElement>(null);
  const [phase, setPhase] = useState<"waiting" | "sweep" | "still">(() => (sweptRings.has(props.jobId) ? "still" : "waiting"));
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    if (phase !== "waiting" || !ring.current) return;
    if (typeof IntersectionObserver === "undefined") {
      setPhase("still");
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        sweptRings.add(props.jobId);
        setPhase("sweep");
      },
      { threshold: 0.6 },
    );
    observer.observe(ring.current);
    return () => observer.disconnect();
  }, [phase, props.jobId]);

  useEffect(() => {
    if (phase !== "sweep") return;
    const start = performance.now();
    let frame = requestAnimationFrame(function count(now) {
      const k = Math.min(1, Math.max(0, (now - start - 120) / 900));
      setProgress(1 - Math.pow(1 - k, 4));
      if (k < 1) frame = requestAnimationFrame(count);
    });
    const done = setTimeout(() => setPhase("still"), 1500);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(done);
    };
  }, [phase]);

  const offset = (CIRCUMFERENCE * (1 - props.score / 100)).toFixed(1);
  return (
    <div className="tile">
      <span ref={ring} className={`ring ${phase}`}>
        <svg viewBox="0 0 72 72">
          <circle cx="36" cy="36" r="30" fill="none" style={{ stroke: "var(--tint-2)" }} strokeWidth="8" />
          <circle
            className="arc"
            cx="36"
            cy="36"
            r="30"
            fill="none"
            style={{ stroke: "var(--brand)" }}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            strokeDashoffset={offset}
            transform="rotate(-90 36 36)"
          />
        </svg>
        <span className="num">{phase === "still" ? props.score : Math.round(props.score * progress)}</span>
      </span>
    </div>
  );
}
