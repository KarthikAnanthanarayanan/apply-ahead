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

const STEP_MS = 650;
const LINE_MS = 3250; // each line stays this long before the next rises in

export function ParsingModal() {
  const [ticks, setTicks] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTicks((n) => n + 1), STEP_MS);
    return () => clearInterval(timer);
  }, []);

  const stepIndex = Math.min(ticks, PARSING_STEPS.length - 1);
  // counter for whcih line to show
  const lineIndex = Math.floor((ticks * STEP_MS) / LINE_MS) % HYPE_LINES.length;
  const share = (stepIndex + 1) / PARSING_STEPS.length;

  return (
    <>
      <h2 id="m-h">Reading your resume</h2>
      <p className="hype" aria-live="polite">
        <span key={lineIndex} className="hype-t">
          <StarIcon />
          {HYPE_LINES[lineIndex]}
        </span>
      </p>
      <div
        className="progress"
        role="progressbar"
        aria-label="Progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
      >
        <span style={{ transform: `scaleX(${share.toFixed(3)})` }} />
      </div>
      <ol className="msteps">
        {PARSING_STEPS.map((label, i) => {
          const done = stepIndex > i;
          const current = stepIndex === i;
          return (
            <li key={label} className={done ? "done" : current ? "cur" : ""}>
              <span aria-hidden="true">{done && <TickIcon />}</span>
              {label}
              <span className="sr">{done ? ", done" : current ? ", in progress" : ""}</span>
            </li>
          );
        })}
      </ol>
    </>
  );
}
