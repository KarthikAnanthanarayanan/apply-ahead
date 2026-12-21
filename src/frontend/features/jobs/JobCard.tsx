import { memo, useCallback, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { errorMessage, request } from "../../api/client";
import type { Job } from "../../api/jobs";
import { isMatch, type Match } from "../../api/matches";
import { OutIcon, SparkIcon, TickIcon } from "../../project/components/Icons";
import { webLink } from "../../lib/webLink";
import { EMPLOYMENT_TYPE_LABELS, WORK_MODE_LABELS } from "../../project/features/jobs/jobLabels";
import { TailorDialog, tailoredAi, tailoredJobs, type TailorSession } from "./TailorDialog";

const CIRCUMFERENCE = 188.5;

// one job card
export const JobCard = memo(function JobCard({
  job,
  appliedOn,
  leaving,
  onApply,
  onMoveBack,
  onAddProfile,
  locked,
  tailor,
}: {
  job: Job | Match;
  appliedOn: string | null; // "4 Dec": on the Applied tab, the day it was applied to
  leaving: boolean; // sliding out
  onApply: (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => void;
  onMoveBack: (job: Job | Match) => void;
  onAddProfile: () => void; // a visitor's "See score"
  locked: boolean; // a visitor's row: its score waits for a profile
  tailor: TailorSession | null; // signed in with a confirmed profile: a job not applied to has Tailor beside Apply
}) {
  const match = isMatch(job) ? job : null;
  const company = job.company?.trim() ?? "";
  const type = job.employmentType && EMPLOYMENT_TYPE_LABELS[job.employmentType];
  const mode = job.workMode && WORK_MODE_LABELS[job.workMode];
  const days = Math.floor((Date.now() - Date.parse(job.postedAt)) / (24 * 60 * 60 * 1000));
  const applied = appliedOn !== null;
  const tailorButton = useRef<HTMLButtonElement>(null);
  const [tailoring, setTailoring] = useState(false);
  const [tailoredIn, setTailoredIn] = useState(() => tailoredAi(job));
  const closeTailor = useCallback(() => {
    setTailoring(false);
    tailorButton.current?.focus({ preventScroll: true });
  }, []);
  const undoTailor = () => {
    tailoredJobs.set(job.jobId, null);
    setTailoredIn(null);
    tailorButton.current?.focus({ preventScroll: true });
    request(`/tailor/${encodeURIComponent(job.jobId)}`, tailor!.token, "DELETE").then(
      () => tailor!.toast("Tailoring undone."),
      (err: unknown) => {
        tailoredJobs.set(job.jobId, tailoredIn);
        setTailoredIn(tailoredIn);
        tailor!.toast(errorMessage(err));
      },
    );
  };
  const applyUrl = webLink(job.applyUrl);
  const applyLink = applyUrl && (
    <a
      className={`apply${applied ? " apply-again" : ""}`}
      href={applyUrl}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => onApply(job, e)}
      onAuxClick={(e) => e.button === 1 && onApply(job, e)}
    >
      {applied ? "Open again" : "Apply"}
      <span className="sr">
        {applied ? ":" : " to"} {job.title}
        {company && ` at ${company}`} (opens in a new tab)
      </span>
      <OutIcon />
    </a>
  );

  return (
    <article className={`job${leaving ? " leaving" : ""}`} data-id={job.jobId}>
      <div className="head">
        {locked ? (
          <Teaser title={job.title} onClick={onAddProfile} />
        ) : match ? (
          <ScoreRing score={match.matchScore} />
        ) : (
          applied && <div className="tile" aria-hidden="true" />
        )}
        <div className="jt">
          <div className="jt-top">
            <h3 title={job.title}>{job.title}</h3>
            {appliedChip("applied-d", appliedOn)}
          </div>
          {(company || job.location) && (
            <p className="co">
              <span className="co-t">
                {company && <b title={company}>{company}</b>}
                {company && job.location && <span className="sr">, </span>}
                {job.location && (
                  <span className="loc" title={job.location}>
                    {job.location}
                  </span>
                )}
              </span>
            </p>
          )}
          <p className="meta">
            {job.pay && (
              <span className="pay-t">
                <span className="sr">Pay: </span>
                {job.pay}
              </span>
            )}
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
              <span className="sr">Posted </span>
              {postedLabel(days)}
            </span>
          </p>
        </div>
        <div className="act">
          {/* Tailoring and applying are one control, read left to right: tailor, then apply. A visitor's Tailor leads to
              Add your profile, as "See score" does. */}
          {(tailor || locked) && !applied ? (
            <div className="pair">
              <button
                ref={tailorButton}
                type="button"
                className={`tailor${tailoredIn ? " done" : ""}`}
                title={locked ? "Add your resume to tailor it" : tailoredIn ? "Tailored" : "Tailor your resume"}
                aria-haspopup={locked ? undefined : "dialog"}
                onClick={() => (locked ? onAddProfile() : setTailoring(true))}
              >
                {tailoredIn ? <TickIcon /> : <SparkIcon />}
                <span aria-hidden="true">{tailoredIn ? "Tailored" : "Tailor"}</span>
                <span className="sr">
                  {tailoredIn
                    ? `Resume tailored for ${job.title}, open again`
                    : `Tailor your resume for ${job.title}${company && ` at ${company}`}`}
                </span>
              </button>
              {applyLink}
            </div>
          ) : (
            applyLink
          )}
          {tailor && tailoredIn && !applied && (
            <button type="button" className="textbtn meta-undo" onClick={undoTailor}>
              Undo tailor<span className="sr"> for {job.title}</span>
            </button>
          )}
          {appliedChip("applied-m", appliedOn)}
          {applied && (
            <button type="button" className="textbtn meta-undo" onClick={() => onMoveBack(job)}>
              Move back<span className="sr"> {job.title} to your jobs</span>
            </button>
          )}
        </div>
      </div>
      {tailoring &&
        tailor &&
        createPortal(
          <TailorDialog
            job={job}
            session={tailor}
            tailoredIn={tailoredIn}
            onClose={closeTailor}
            onSent={setTailoredIn}
            onApply={onApply}
          />,
          document.body,
        )}
    </article>
  );
});

// The posted chip: "Today", "1 day ago", "12 days ago" up to 20 days, then weeks up to 8, then "2+ months ago"; green
// for three days. Screen readers hear "Posted" before it.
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
        <svg viewBox="0 0 72 72" role="img" aria-label={`Match score ${props.score} out of 100`}>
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
        <span className="num" aria-hidden="true">
          {props.score}
        </span>
      </span>
    </div>
  );
}

// Visitors: where the score will be, the same ring holds a question mark, with "See score" under it. It's one button
// that opens Add your profile.
function Teaser(props: { title: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="tease"
      title="Add your profile to see your score"
      aria-label={`See score for ${props.title}. Add your profile to see it.`}
      onClick={props.onClick}
    >
      <span className="ring">
        <svg viewBox="0 0 72 72" aria-hidden="true">
          <circle cx="36" cy="36" r="30" fill="none" style={{ stroke: "var(--line)" }} strokeWidth="8" />
        </svg>
        <span className="t-num" aria-hidden="true" data-n="?" />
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
