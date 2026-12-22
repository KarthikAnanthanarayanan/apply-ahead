import { useEffect, useState } from "react";
import { StarIcon, TickIcon } from "../../jobs/components/Icons";
import { prefersReducedMotion } from "../../jobs/helpers/reducedMotion";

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
const REDUCED_STEP_MS = 150;
const LINE_MS = 3200; // each line stays this long before the next rises in

export function ParsingModal() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setStep((n) => Math.min(n + 1, PARSING_STEPS.length - 1)), prefersReducedMotion() ? REDUCED_STEP_MS : STEP_MS);
    return () => clearInterval(timer);
  }, []);
  const share = (step + 1) / PARSING_STEPS.length;

  // counter for whcih line to show
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTurn((n) => n + 1), LINE_MS);
    return () => clearInterval(timer);
  }, []);

  return (
    <>
      <h2 id="m-h">Reading your resume</h2>
      <p className="hype" aria-live="polite">
        <span key={turn} className="hype-t">
          <StarIcon />
          {HYPE_LINES[turn % HYPE_LINES.length]}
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
          const done = step > i;
          const current = step === i;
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
