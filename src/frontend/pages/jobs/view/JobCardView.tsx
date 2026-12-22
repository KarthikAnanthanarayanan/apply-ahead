import type { ReactNode, RefObject } from "react";
import type { Job, TailorAi } from "../../../api/jobs";
import { isMatch } from "../../../api/matches";
import { OutIcon, SparkIcon, TickIcon } from "../components/Icons";
import { EMPLOYMENT_TYPE_LABELS, WORK_MODE_LABELS } from "../helpers/jobLabels";
import { webLink } from "../helpers/webLink";

const CIRCUMFERENCE = 188.5;

export function JobCardView(props: {
  job: Job;
  appliedOn: string | null;
  ready: boolean;
  tailoredIn: TailorAi | null;
  tailorButton: RefObject<HTMLButtonElement | null>;
  onApply: () => void;
  onTailor: () => void;
  onUndoTailor: () => void;
  onMoveBack: () => void;
  onAddProfile: () => void;
  leaving: boolean;
  children: ReactNode;
}) {
  // metadata
  const job = props.job;
  const score = isMatch(job) ? job.matchScore : null;
  const company = job.company?.trim() ?? "";
  const applyUrl = webLink(job.applyUrl);
  const applied = props.appliedOn !== null;
  const type = job.employmentType && EMPLOYMENT_TYPE_LABELS[job.employmentType];
  const mode = job.workMode && WORK_MODE_LABELS[job.workMode];
  const days = Math.floor((Date.now() - Date.parse(job.postedAt)) / (24 * 60 * 60 * 1000));

  // apply components because its used 2wice instead of once (in tailor apply and apply)
  const applyLink = applyUrl && (
    <a
      className={`apply${applied ? " apply-again" : ""}`}
      href={applyUrl}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => (event.detail > 1 ? event.preventDefault() : props.onApply())}
      onAuxClick={(e) => e.button === 1 && props.onApply()}
    >
      {applied ? "Open again" : "Apply"}
      <OutIcon />
    </a>
  );

  return (
    <article className={`job${props.leaving ? " leaving" : ""}`} data-id={job.jobId}>
      <div className="head">
        {!props.ready ? (
          <Teaser onClick={props.onAddProfile} />
        ) : score !== null ? (
          <ScoreRing score={score} />
        ) : (
          applied && <div className="tile" />
        )}
        <div className="jt">
          <div className="jt-top">
            <h3 title={job.title}>{job.title}</h3>
            {appliedChip("applied-d", props.appliedOn)}
          </div>
          {(company || job.location) && (
            <p className="co">
              <span className="co-t">
                {company && <b title={company}>{company}</b>}
                {job.location && (
                  <span className="loc" title={job.location}>
                    {job.location}
                  </span>
                )}
              </span>
            </p>
          )}
          <p className="meta">
            {job.pay && <span className="pay-t">{job.pay}</span>}
            {type && (
              <span className="mc" data-c="blue">
                {type}
              </span>
            )}
            {mode && (
              <span className="mc" data-c="teal">
                {mode}
              </span>
            )}
            <span className="mc" data-c={days <= 3 ? "green" : "slate"}>
              {postedLabel(days)}
            </span>
          </p>
        </div>
        <div className="act">
          {/* Tailoring and applying are one control, read left to right: tailor, then apply. A visitor's Tailor leads to
              Add your profile, as "See score" does. */}
          {!applied ? (
            <div className="pair">
              <button
                ref={props.tailorButton}
                type="button"
                className={`tailor${props.tailoredIn ? " done" : ""}`}
                title={!props.ready ? "Add your resume to tailor it" : props.tailoredIn ? "Tailored" : "Tailor your resume"}
                onClick={props.ready ? props.onTailor : props.onAddProfile}
              >
                {props.tailoredIn ? <TickIcon /> : <SparkIcon />}
                <span>{props.tailoredIn ? "Tailored" : "Tailor"}</span>
              </button>
              {applyLink}
            </div>
          ) : (
            applyLink
          )}
          {props.ready && props.tailoredIn && !applied && (
            <button type="button" className="textbtn meta-undo" onClick={props.onUndoTailor}>
              Undo tailor
            </button>
          )}
          {appliedChip("applied-m", props.appliedOn)}
          {applied && (
            <button type="button" className="textbtn meta-undo" onClick={(event) => event.detail < 2 && props.onMoveBack()}>
              Move back
            </button>
          )}
        </div>
      </div>
      {props.children}
    </article>
  );
}

// The posted chip: "Today", "1 day ago", "12 days ago" up to 20 days, then weeks up to 8, then "2+ months ago"; green
// for three days.
function postedLabel(days: number): string {
  if (days < 1) return "Today";
  if (days === 1) return "1 day ago";
  if (days <= 20) return `${days} days ago`;
  if (days <= 56) return `${Math.round(days / 7)} weeks ago`;
  return "2+ months ago";
}

// A scored job's ring: 52px, brand (blue) from 70 (the GOOD band), slate below, faded under 50.
function ScoreRing(props: { score: number }) {
  const offset = (CIRCUMFERENCE * (1 - props.score / 100)).toFixed(1);
  const colour = props.score >= 70 ? "var(--brand)" : "var(--slate)";
  return (
    <div className="tile">
      <span className="ring">
        <svg viewBox="0 0 72 72">
          <circle cx="36" cy="36" r="30" fill="none" style={{ stroke: "var(--line)" }} strokeWidth="8" />
          <circle
            className="arc"
            cx="36"
            cy="36"
            r="30"
            fill="none"
            style={{ stroke: colour, strokeOpacity: props.score < 50 ? 0.4 : 1 }}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            strokeDashoffset={offset}
            transform="rotate(-90 36 36)"
          />
        </svg>
        <span className="num">{props.score}</span>
      </span>
    </div>
  );
}

// Visitors: where the score will be, the same ring holds a question mark, with "See score" under it. It's one button
// that opens Add your profile.
function Teaser(props: { onClick: () => void }) {
  return (
    <button type="button" className="tease" title="Add your profile to see your score" onClick={props.onClick}>
      <span className="ring">
        <svg viewBox="0 0 72 72">
          <circle cx="36" cy="36" r="30" fill="none" style={{ stroke: "var(--line)" }} strokeWidth="8" />
        </svg>
        <span className="t-num" data-n="?" />
      </span>
      <span className="tease-t">See score</span>
    </button>
  );
}

function appliedChip(place: "applied-d" | "applied-m", appliedOn: string | null) {
  return (
    appliedOn !== null && (
      <span className={`mc ${place}`} data-c="done">
        <TickIcon />
        Applied {appliedOn}
      </span>
    )
  );
}
