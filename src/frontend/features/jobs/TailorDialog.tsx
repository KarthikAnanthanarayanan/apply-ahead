import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { errorMessage, request } from "../../api/client";
import type { Job } from "../../api/jobs";
import { isMatch, type Match } from "../../api/matches";
import { CrossIcon, LiftArrowIcon, OutIcon, SparkIcon, TickIcon } from "../../project/components/Icons";
import { webLink } from "../../lib/webLink";
import { prefersReducedMotion } from "../../project/lib/reducedMotion";

// What the card needs to tailor: the signed-in user's token and the app's toast.
export interface TailorSession {
  token: string;
  toast: (text: string) => void;
}

// GET /api/tailor/:jobId
interface Tailored {
  prompt: string;
  links: { chatgpt: string; claude: string; prefilled: boolean }; // prefilled false: plain pages, the prompt is pasted
}

type Ai = "ChatGPT" | "Claude";

// The jobs tailored this session and the AI each was opened in, over the lists loaded before (saved on the server).
export const tailoredJobs = new Map<string, Ai | null>();

// Jobs whose picture has played: it plays on the dialog's first opening only.
const playedJobs = new Set<string>();

const CIRCUMFERENCE = 188.5;

// Tailor your resume: a picture (the score now and tailored when tailoring lifts it, the resume being rewritten when
// there's no score), and the AIs to open the prompt in. A picked AI's link opens it in a new tab (a real link, so it's
// never blocked) and copies the prompt as a spare; half a second later the dialog says where it opened, with Apply under
// it.
export function TailorDialog({
  job,
  session,
  onClose,
  onSent,
  onApply,
}: {
  job: Job | Match;
  session: TailorSession;
  onClose: () => void;
  onSent: (ai: Ai) => void;
  onApply: (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [tailored, setTailored] = useState<Tailored | null>(null);
  const [error, setError] = useState("");
  const [sentTo, setSentTo] = useState<Ai | null>(() => tailoredAi(job));
  const [picking, setPicking] = useState(false); // Change: the AIs again
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    let on = true;
    request<Tailored>(`/tailor/${encodeURIComponent(job.jobId)}`, session.token).then(
      (answer) => on && setTailored(answer),
      (err: unknown) => on && setError(errorMessage(err)),
    );
    return () => {
      on = false;
    };
  }, [job.jobId, session.token]);

  // Focus moves into the dialog as it opens; Escape closes it.
  useEffect(() => {
    const focus = setTimeout(() => box.current?.focus(), 30);
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      clearTimeout(focus);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [onClose]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  const pick = (ai: Ai) => {
    if (!tailored) return;
    copyNow(tailored.prompt);
    void request(`/tailor/${encodeURIComponent(job.jobId)}/${ai.toLowerCase()}`, session.token, "POST").catch(() => {});
    session.toast(tailored.links.prefilled ? `Opened ${ai} with your prompt.` : `Prompt copied. Paste it in ${ai}.`);
    timers.current.push(
      setTimeout(() => {
        tailoredJobs.set(job.jobId, ai);
        setSentTo(ai);
        setPicking(false);
        onSent(ai);
      }, 500),
    );
  };

  // A resume written for the job is assumed to lift its match by 6, up to 99: a modest estimate, the same for every job.
  const score = isMatch(job) ? job.matchScore : null;
  const tailoredScore = score === null ? null : Math.min(99, score + 6);
  const [still] = useState(() => !!sentTo || playedJobs.has(job.jobId) || prefersReducedMotion()); // the picture plays once
  useEffect(() => {
    playedJobs.add(job.jobId);
  }, [job.jobId]);
  // The one step left in ChatGPT or Claude: press Enter (tap Send on a phone), or paste first when the prompt was too long
  // for the link.
  const applyUrl = webLink(job.applyUrl);
  const prefilled = tailored?.links.prefilled ?? true;
  const key = window.matchMedia?.("(pointer:coarse)").matches ? (
    <>
      tap <kbd>Send</kbd>
    </>
  ) : (
    <>
      press <kbd>Enter ⏎</kbd>
    </>
  );
  return (
    <div className="modal" data-kind="tailor" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby="tl-h" tabIndex={-1}>
        <div id="modal-body">
          <button type="button" className="ibtn tl-x" aria-label="Close" onClick={onClose}>
            <CrossIcon />
          </button>
          <div className="tl-hero">
            {score !== null && tailoredScore! > score ? (
              <Lift score={score} tailored={tailoredScore!} still={still} />
            ) : (
              <ResumePicture still={still} />
            )}
          </div>
          <div className="tl-head">
            <h2 id="tl-h">Tailor your resume</h2>
          </div>
          {error && <p role="alert">{error}</p>}
          {sentTo && !picking ? (
            <div className="tl-sent">
              <div className="tl-sent-row">
                <TickIcon />
                <span>
                  <b>Opened in {sentTo}</b>
                  {!prefilled && <i>Paste, then {key} there</i>}
                </span>
                <button type="button" className="tl-again" onClick={() => setPicking(true)}>
                  Change
                </button>
              </div>
              {applyUrl && (
                <a
                  className="choose tl-apply"
                  href={applyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => {
                    onApply(job, event);
                    onClose();
                  }}
                >
                  Apply
                  <OutIcon />
                  <span className="sr"> (opens the employer’s site in a new tab)</span>
                </a>
              )}
            </div>
          ) : (
            <>
              <div className="tl-ai" role="group" aria-label="Open with" aria-busy={!tailored}>
                {(["ChatGPT", "Claude"] as const).map((ai) => (
                  <a
                    key={ai}
                    className={tailored ? undefined : "is-busy"}
                    href={tailored ? (ai === "ChatGPT" ? tailored.links.chatgpt : tailored.links.claude) : undefined}
                    target="_blank"
                    rel="noopener"
                    onClick={() => pick(ai)}
                  >
                    {ai}
                    <OutIcon />
                    <span className="sr">
                      {prefilled ? ", opens with your prompt in a new tab" : ": your prompt is copied, paste it in the new tab"}
                    </span>
                  </a>
                ))}
              </div>
              <p className="tl-hint">{prefilled ? <>Then {key}</> : <>Then paste and {key}</>}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// The AI the job's prompt was opened in: this session's pick, else the one saved.
export function tailoredAi(job: Job): Ai | null {
  const picked = tailoredJobs.get(job.jobId);
  if (picked !== undefined) return picked;
  return job.tailoredIn ? (job.tailoredIn === "claude" ? "Claude" : "ChatGPT") : null;
}

// The score now and tailored, side by side. On the dialog's first opening for the job the tailored ring sweeps from the
// score to its own (1100ms after 200ms) while its number counts up with it, then three sparkles burst from it; with
// reduced motion, or opened again, it's still.
function Lift({ score, tailored, still }: { score: number; tailored: number; still: boolean }) {
  const [shown, setShown] = useState(still ? tailored : score);
  useEffect(() => {
    if (still) return;
    const raf = { id: 0 };
    const start = performance.now();
    raf.id = requestAnimationFrame((now) => countLift(now, start, score, tailored, setShown, raf));
    return () => cancelAnimationFrame(raf.id);
  }, [still, score, tailored]);
  return (
    <div className={`tl-lift${still ? " still" : ""}`} role="img" aria-label={`Tailoring lifts this match from ${score} to ${tailored}`}>
      <span className="tl-step">
        <Ring className="tl-r-now" shown={score} style={{ strokeDashoffset: offset(score) }} />
        <i>now</i>
      </span>
      <LiftArrowIcon />
      <span className="tl-step">
        <Ring className="tl-r-new" shown={shown} style={{ "--to": offset(tailored) } as CSSProperties}>
          <i className="tl-spark" aria-hidden="true" />
          <i className="tl-spark" aria-hidden="true" />
          <i className="tl-spark" aria-hidden="true" />
        </Ring>
        <i>tailored</i>
      </span>
    </div>
  );
}

function countLift(now: number, start: number, from: number, to: number, setShown: (n: number) => void, raf: { id: number }) {
  const k = Math.min(1, Math.max(0, (now - start - 200) / 1100));
  setShown(Math.round(from + (to - from) * (1 - Math.pow(1 - k, 4))));
  if (k < 1) raf.id = requestAnimationFrame((t) => countLift(t, start, from, to, setShown, raf));
}

const offset = (score: number) => (CIRCUMFERENCE * (1 - score / 100)).toFixed(1);

function Ring({ className, shown, style, children }: { className: string; shown: number; style: CSSProperties; children?: ReactNode }) {
  return (
    <span className={`tl-ring ${className}`}>
      <svg viewBox="0 0 72 72" aria-hidden="true">
        <circle cx="36" cy="36" r="30" fill="none" strokeWidth="7" />
        <circle
          className="tl-arc"
          cx="36"
          cy="36"
          r="30"
          fill="none"
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
          transform="rotate(-90 36 36)"
          style={style}
        />
      </svg>
      <b>{shown}</b>
      {children}
    </span>
  );
}

// A job with no score to lift (More roles): the resume itself, plain before and written for this job after.
function ResumePicture({ still }: { still: boolean }) {
  return (
    <div className={`tl-doc${still ? " still" : ""}`} aria-hidden="true">
      <span className="tl-pg tl-old">
        <span className="tl-sheet">
          <i />
          <i />
          <i />
          <i />
          <i />
          <i />
        </span>
      </span>
      <LiftArrowIcon />
      <span className="tl-pg tl-new">
        <span className="tl-sheet">
          <i />
          <i />
          <i className="hl" />
          <i />
          <i className="hl" />
          <i className="hl" />
        </span>
        <SparkIcon />
      </span>
    </div>
  );
}

// Copies inside the click itself, before the new tab takes the focus the clipboard needs.
function copyNow(text: string) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  if (!copied) navigator.clipboard?.writeText(text).catch(() => {});
}
