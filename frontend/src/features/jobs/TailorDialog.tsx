import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { errorMessage, request } from "../../api/client";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { ChevronIcon, CopyIcon, CrossIcon, LiftArrowIcon, OutIcon, TickIcon } from "../../components/Icons";
import { prefersReducedMotion } from "../../lib/reducedMotion";

// What the card needs to tailor: the signed-in user's token and the app's toast.
export interface TailorSession {
  token: string;
  toast: (text: string) => void;
}

// GET /api/tailor/:jobId
interface Tailored {
  prompt: string;
  links: { chatgpt: string; claude: string; prefilled: boolean }; // prefilled false: plain pages, the prompt is pasted
  score: number | null;
  tailoredScore: number | null; // an estimate
}

type Ai = "ChatGPT" | "Claude";

// The jobs tailored this session and the AI each was opened in. Kept until the page reloads, never saved.
export const tailoredJobs = new Map<string, Ai>();

// Jobs whose lift has played: it plays on the dialog's first opening only.
const liftedJobs = new Set<string>();

const CIRCUMFERENCE = 188.5;
const HEADINGS = new Set([
  "HOW FAR TO TAILOR (this is the most important part)",
  "STRUCTURE (top to bottom, single column, standard headings exactly as written)",
  "BULLETS",
  "LAYOUT OF THE PDF",
  "BEFORE YOU SEND IT, CHECK",
  "THE JOB",
  "MY PROFILE",
  "WHAT TO GIVE ME",
]);

// Tailor your resume: the score now and tailored (when tailoring lifts it), the prompt, and the AIs to open it in. A
// picked AI's link opens it in a new tab (a real link, so it's never blocked) and copies the prompt as a spare; half a
// second later the dialog says where it opened, with Apply under it.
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
  const [sentTo, setSentTo] = useState<Ai | null>(() => tailoredJobs.get(job.jobId) ?? null);
  const [picking, setPicking] = useState(false); // Change: the AIs again
  const [whole, setWhole] = useState(false); // the whole prompt shown
  const [copied, setCopied] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    let on = true;
    request<Tailored>(`/tailor/${encodeURIComponent(job.jobId)}`, { token: session.token }).then(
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

  const { score, tailoredScore } = tailored ?? { score: null, tailoredScore: null };
  const showLift = score !== null && tailoredScore !== null && tailoredScore > score;
  return (
    <div className="modal" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={box} className="dialog tl-dialog" role="dialog" aria-modal="true" aria-labelledby="tl-h" tabIndex={-1}>
        <div className="tl-head">
          <h2 id="tl-h">Tailor your resume</h2>
          <button type="button" className="tl-x" aria-label="Close" onClick={onClose}>
            <CrossIcon />
          </button>
        </div>
        <div className="tl-stack">
          {!tailored && !error && (
            <div className="tl-loading" role="status">
              <span className="sr">Writing your prompt</span>
              <i />
              <i />
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          {showLift && <Lift jobId={job.jobId} score={score} tailored={tailoredScore} />}
          {tailored && (
            <div className={`tl-prompt${whole ? " open" : ""}`}>
              <button
                type="button"
                className={`tl-copy${copied ? " ok" : ""}`}
                aria-label="Copy the prompt"
                title="Copy"
                onClick={() => {
                  copyNow(tailored.prompt);
                  setCopied(true);
                  session.toast("Prompt copied.");
                  timers.current.push(setTimeout(() => setCopied(false), 1600));
                }}
              >
                {copied ? <TickIcon /> : <CopyIcon />}
              </button>
              <pre id="tl-p">
                {tailored.prompt.split("\n").map((line, i) => (
                  <span key={i}>
                    {i > 0 && "\n"}
                    {HEADINGS.has(line) ? <b>{line}</b> : line}
                  </span>
                ))}
              </pre>
              <button
                type="button"
                className="tl-more"
                aria-expanded={whole}
                aria-controls="tl-p"
                aria-label={whole ? "Show less of the prompt" : "Show the whole prompt"}
                onClick={() => setWhole(!whole)}
              >
                <ChevronIcon />
              </button>
            </div>
          )}
          {tailored &&
            (sentTo && !picking ? (
              <div className="tl-sent">
                <p className="tl-sent-row">
                  <TickIcon />
                  <span>Opened in {sentTo}</span>
                  <button type="button" className="tl-again" onClick={() => setPicking(true)}>
                    Change
                  </button>
                </p>
                {job.applyUrl && (
                  <a
                    className="apply tl-full"
                    href={job.applyUrl}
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
                <p className="tl-k">Get your PDF from</p>
                <div className="tl-ai">
                  {(["ChatGPT", "Claude"] as const).map((ai) => (
                    <a
                      key={ai}
                      className="apply"
                      href={ai === "ChatGPT" ? tailored.links.chatgpt : tailored.links.claude}
                      target="_blank"
                      rel="noopener"
                      onClick={() => pick(ai)}
                    >
                      {ai}
                      {!tailored.links.prefilled && (
                        <span className="tl-paste" aria-hidden="true">
                          paste
                        </span>
                      )}
                      <span className="sr">
                        {tailored.links.prefilled
                          ? ", opens with your prompt in a new tab"
                          : ": your prompt is copied, paste it in the new tab"}
                      </span>
                    </a>
                  ))}
                </div>
              </>
            ))}
        </div>
      </div>
    </div>
  );
}

// The score now and tailored, side by side. On the dialog's first opening for the job the tailored ring sweeps from the
// score to its own (1100ms after 200ms) while its number counts up with it, then the gain pops in; with reduced motion,
// or opened again, it's still.
function Lift({ jobId, score, tailored }: { jobId: string; score: number; tailored: number }) {
  const [animate] = useState(() => !liftedJobs.has(jobId) && !prefersReducedMotion());
  const [shown, setShown] = useState(animate ? score : tailored);
  useEffect(() => {
    liftedJobs.add(jobId);
    if (!animate) return;
    const raf = { id: 0 };
    const start = performance.now();
    raf.id = requestAnimationFrame((now) => countLift(now, start, score, tailored, setShown, raf));
    return () => cancelAnimationFrame(raf.id);
  }, [animate, jobId, score, tailored]);
  return (
    <div className={`tl-lift${animate ? "" : " still"}`} role="img" aria-label={`Tailoring lifts this match from ${score} to ${tailored}`}>
      <span className="tl-step">
        <Ring shown={score} style={{ strokeDashoffset: offset(score) }} />
        <i>now</i>
      </span>
      <LiftArrowIcon />
      <span className="tl-step">
        <Ring shown={shown} style={{ "--to": offset(tailored) } as CSSProperties} isNew>
          <span className="tl-gain">+{tailored - score}</span>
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

function Ring({ shown, style, isNew, children }: { shown: number; style: CSSProperties; isNew?: boolean; children?: ReactNode }) {
  return (
    <span className={`tl-big${isNew ? " new" : ""}`}>
      <svg viewBox="0 0 72 72" aria-hidden="true">
        <circle cx="36" cy="36" r="30" fill="none" strokeWidth="7" />
        <circle
          className="arc"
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
