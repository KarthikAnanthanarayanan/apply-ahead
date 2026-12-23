import { useEffect, useState } from "react";
import { StarIcon, TickIcon } from "../../jobs/components/Icons";

const PARSING_STEPS = [
  "Reading every line of your resume",
  "Finding what you’ve built",
  "Pulling out the skills employers want",
  "Finding the roles you’d win",
];

const HYPE_LINES = [
  "This is LinkedIn on steroids.",
  "Finding the best jobs you’d never have seen.",
  "Pulled from startups, big companies and everyone in between.",
];

const STEP_MS = 3250;
const LINE_MS = 3250; // each line stays this long before the next rises in

export function ParsingModal() {
  const [ticks, setTicks] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTicks((n) => n + 1), STEP_MS);
    return () => clearInterval(timer);
  }, []);

  const stepIndex = Math.min(ticks, PARSING_STEPS.length);
  const lineIndex = Math.floor((ticks * STEP_MS) / LINE_MS) % HYPE_LINES.length;
  const share = (stepIndex + 1) / (PARSING_STEPS.length + 1);

  return (
    <>
      <h2>Reading your resume</h2>
      <p className="hype">
        <span key={lineIndex} className="hype-t">
          <StarIcon />
          {HYPE_LINES[lineIndex]}
        </span>
      </p>
      <div className="progress">
        <span style={{ transform: `scaleX(${share.toFixed(3)})` }} />
      </div>
      <ol className="msteps">
        {PARSING_STEPS.map((label, i) => (
          <li key={label} className={stepIndex > i ? "done" : stepIndex === i ? "cur" : ""}>
            <span>{stepIndex > i && <TickIcon />}</span>
            {label}
          </li>
        ))}
      </ol>
    </>
  );
}
