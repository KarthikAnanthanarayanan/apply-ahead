import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { errorMessage, request } from "../../api/client";
import type { Job } from "../../api/jobs";
import { isMatch, type Match } from "../../api/matches";
import { OutIcon, SparkIcon, TickIcon } from "../../project/components/Icons";
import { readStored, writeStored } from "../../lib/storage";
import { webLink } from "../../lib/webLink";
import { cardOf } from "../../project/features/jobs/flyToTab";
import { EMPLOYMENT_TYPE_LABELS, WORK_MODE_LABELS } from "../../project/features/jobs/jobLabels";
import { prefersReducedMotion } from "../../project/lib/reducedMotion";
import { TailorDialog, tailoredAi, tailoredJobs, type TailorSession } from "./TailorDialog";

const CIRCUMFERENCE = 188.5;
const TAILORING_KEY = "applyahead:tailoring";
let tailoringBefore = readStored("session", TAILORING_KEY);

// Cards already shown once, so showing them again (a tab switched back, a list redrawn) doesn't replay their entrance.
// Cleared when the scores change.
export const shownCards = new Set<string>();

// Jobs whose ring has swept this visit. Kept until the page reloads, whatever happens to the scores: a ring sweeps once.
const sweptRings = new Set<string>();

let wave = 0;
let waveTimer: ReturnType<typeof setTimeout> | undefined;

type OnEntry = (entry: IntersectionObserverEntry, order: number) => void;

// One IntersectionObserver per kind of watch, shared by every card.
function sharedObserver(options: IntersectionObserverInit) {
  const watched = new Map<Element, OnEntry>();
  let observer: IntersectionObserver | null = null;
  return (el: Element, onEntry: OnEntry): (() => void) => {
    if (typeof IntersectionObserver === "undefined") {
      let on = true;
      queueMicrotask(() => on && onEntry({ isIntersecting: true, target: el } as unknown as IntersectionObserverEntry, 0));
      return () => {
        on = false;
      };
    }
    observer ??= new IntersectionObserver((entries) => {
      let order = 0;
      for (const entry of entries) watched.get(entry.target)?.(entry, entry.isIntersecting ? order++ : 0);
    }, options);
    watched.set(el, onEntry);
    observer.observe(el);
    return () => {
      observer?.unobserve(el);
      watched.delete(el);
    };
  };
}

const watchRows = sharedObserver({ threshold: 0.08, rootMargin: "0px 0px -6% 0px" });
const watchRings = sharedObserver({ threshold: 0.6 });
const watchTeasers = sharedObserver({ threshold: 0.9 });

// Two zones. Left: what the job is: a title held to two lines, the employer and location held to one, and one line of
// facts (pay, type, mode, posted) where anything unknown is simply left out. Right: the action. The same in every tab,
// however messy the data.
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
  const ref = useRef<HTMLElement>(null);
  const match = isMatch(job) ? job : null;
  // A row rises in the first time it scrolls into view, a few at a time (45ms apart, up to 7).
  const key = `${match ? "s" : "v"}:${job.jobId}`;
  const [phase, setPhase] = useState<"waiting" | "in" | "instant">(() =>
    prefersReducedMotion() || shownCards.has(key) ? "instant" : "waiting",
  );
  useLayoutEffect(() => {
    if (phase !== "waiting" || !ref.current) return;
    shownCards.add(key);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = watchRows(ref.current, (entry, order) => {
      if (!entry.isIntersecting) return;
      stop();
      timer = setTimeout(() => setPhase("in"), Math.min(order, 7) * 45);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
    // Runs once per card: the motion is for its first appearance.
  }, []);
  const company = job.company?.trim() ?? "";
  const type = job.employmentType && EMPLOYMENT_TYPE_LABELS[job.employmentType];
  const mode = job.workMode && WORK_MODE_LABELS[job.workMode];
  // The posted chip: "Today", "1 day ago", "12 days ago" up to 20 days, then weeks up to 8, then "2+ months ago"; green
  // for three days. Screen readers hear "Posted" before it.
  const postedAt = Date.parse(job.postedAt);
  const days = Math.max(0, Math.floor((Date.now() - postedAt) / (24 * 60 * 60 * 1000)));
  const posted = Number.isNaN(postedAt)
    ? null
    : days === 0
      ? "Today"
      : days === 1
        ? "1 day ago"
        : days <= 20
          ? `${days} days ago`
          : days <= 56
            ? `${Math.round(days / 7)} weeks ago`
            : "2+ months ago";
  const applied = appliedOn !== null;
  const tailorButton = useRef<HTMLButtonElement>(null);
  const [tailoring, setTailoring] = useState(() => !!tailor && tailoringBefore === job.jobId);
  useEffect(() => {
    if (!tailor || tailoringBefore === null) return;
    if (!cardOf(tailoringBefore)) writeStored("session", TAILORING_KEY, null);
    tailoringBefore = null;
  }, [tailor]);
  useEffect(() => {
    if (!tailoring) return;
    writeStored("session", TAILORING_KEY, job.jobId);
    return () => writeStored("session", TAILORING_KEY, null);
  }, [tailoring, job.jobId]);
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

  const classes = ["job", phase !== "waiting" && "in", phase === "instant" && "instant", leaving && "leaving"];
  return (
    <article ref={ref} className={classes.filter(Boolean).join(" ")} data-id={job.jobId}>
      <div className="head">
        {locked ? (
          <Teaser title={job.title} onClick={onAddProfile} />
        ) : match ? (
          <ScoreRing jobId={job.jobId} score={match.matchScore} />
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
          {(job.pay || type || mode || posted) && (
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
              {posted && (
                <span className="mc" data-c={days <= 3 ? "green" : "slate"}>
                  <span className="sr">Posted </span>
                  {posted}
                </span>
              )}
            </p>
          )}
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
          <TailorDialog job={job} session={tailor} onClose={closeTailor} onSent={setTailoredIn} onApply={onApply} />,
          document.body,
        )}
    </article>
  );
});

// A scored job's ring: 52px, brand (blue) from 70 (the GOOD band), slate below, faded under 50.
// The first time it comes into view in a visit, its arc sweeps round from empty to the score (the .sweep animation in
// app.css: 1400ms after 100ms) while the number counts up with it (quartic, 900ms, after 120ms). After that the ring is
// full and still: scrolling back, switching tabs, redrawing and new scores never replay it. With reduced motion it's
// still from the start.
function ScoreRing({ jobId, score }: { jobId: string; score: number }) {
  const ring = useRef<HTMLSpanElement>(null);
  const [phase, setPhase] = useState<"waiting" | "sweeping" | "still">(() =>
    prefersReducedMotion() || sweptRings.has(jobId) ? "still" : "waiting",
  );
  const [counted, setCounted] = useState(0);
  const latestScore = useRef(score);
  useLayoutEffect(() => {
    latestScore.current = score;
  }, [score]);

  useEffect(() => {
    if (phase !== "waiting" || !ring.current) return;
    const stop = watchRings(ring.current, (entry) => {
      if (!entry.isIntersecting) return;
      stop();
      sweptRings.add(jobId);
      setPhase("sweeping");
    });
    return stop;
  }, [phase, jobId]);

  useEffect(() => {
    if (phase !== "sweeping") return;
    const start = performance.now();
    const raf = { id: 0 };
    raf.id = requestAnimationFrame((now) => countRing(now, start, latestScore, setCounted, raf));
    // Still once the arc has finished too, so a later score shows at once rather than counting up again.
    const done = setTimeout(() => setPhase("still"), 1500); // app.css: .tile .ring.sweep .arc
    return () => {
      cancelAnimationFrame(raf.id);
      clearTimeout(done);
    };
  }, [phase]);

  const offset = (CIRCUMFERENCE * (1 - score / 100)).toFixed(1);
  const colour = score >= 70 ? "var(--brand)" : "var(--slate)";
  return (
    <div className="tile">
      <span ref={ring} className={`ring${phase !== "waiting" ? " sweep" : ""}${phase === "still" ? " instant" : ""}`}>
        <svg viewBox="0 0 72 72" role="img" aria-label={`Match score ${score} out of 100`}>
          <circle cx="36" cy="36" r="30" fill="none" style={{ stroke: "var(--line)" }} strokeWidth="8" />
          <circle
            className="arc"
            cx="36"
            cy="36"
            r="30"
            fill="none"
            style={{ stroke: colour, strokeOpacity: score < 50 ? 0.4 : 1, "--off": offset } as CSSProperties}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            strokeDashoffset={offset}
            transform="rotate(-90 36 36)"
          />
        </svg>
        <span className="num" aria-hidden="true">
          {phase === "still" ? score : phase === "sweeping" ? Math.min(counted, score) : 0}
        </span>
      </span>
    </div>
  );
}

function countRing(now: number, start: number, score: { current: number }, setCounted: (n: number) => void, raf: { id: number }) {
  const k = Math.min(1, Math.max(0, (now - start - 120) / 900)); // the arc starts sweeping first
  setCounted(Math.round(score.current * (1 - Math.pow(1 - k, 4))));
  if (k < 1) raf.id = requestAnimationFrame((t) => countRing(t, start, score, setCounted, raf));
}

// Visitors: where the score will be, the same ring holds a question mark, with "See score" under it. It's one button
// that opens Add your profile. The pill pulses twice as its row arrives on screen, and again whenever it scrolls back
// into view; rows arriving together pulse a beat apart. Nothing loops on its own, and nothing moves with reduced motion.
function Teaser({ title, onClick }: { title: string; onClick: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [beat, setBeat] = useState(0); // 0: resting; each new number restarts the pulse
  useEffect(() => {
    if (prefersReducedMotion() || !button.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = watchTeasers(button.current, (entry) => {
      clearTimeout(timer);
      if (!entry.isIntersecting) {
        setBeat(0);
        return;
      }
      const delay = 500 + Math.min(wave++, 5) * 180;
      clearTimeout(waveTimer);
      waveTimer = setTimeout(() => (wave = 0), 400);
      timer = setTimeout(() => setBeat((n) => n + 1), delay);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, []);
  return (
    <button
      ref={button}
      type="button"
      className="tease"
      title="Add your profile to see your score"
      aria-label={`See score for ${title}. Add your profile to see it.`}
      onClick={onClick}
    >
      <span className="ring">
        <svg viewBox="0 0 72 72" aria-hidden="true">
          <circle cx="36" cy="36" r="30" fill="none" style={{ stroke: "var(--line)" }} strokeWidth="8" />
        </svg>
        <span className="t-num" aria-hidden="true" data-n="?" />
      </span>
      <span key={beat} className={`tease-t${beat ? " beat" : ""}`}>
        See score
      </span>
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
