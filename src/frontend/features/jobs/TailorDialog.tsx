import { useEffect, useRef, useState, type MouseEvent } from "react";
import { errorMessage, request } from "../../api/client";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { CrossIcon, LiftArrowIcon, OutIcon, SparkIcon, TickIcon } from "../../project/components/Icons";
import { trapTab } from "../../lib/trapTab";
import { webLink } from "../../lib/webLink";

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

// Tailor your resume: a picture (the resume being rewritten), and the AIs to open the prompt in. A picked AI's link opens it in a new tab (a real link, so it's
// never blocked) and copies the prompt as a spare.
export function TailorDialog(props: {
  job: Job | Match;
  session: TailorSession;
  tailoredIn: Ai | null;
  onClose: () => void;
  onSent: (ai: Ai | null) => void;
  onApply: (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [tailored, setTailored] = useState<Tailored | null>(null);
  const [error, setError] = useState("");
  const [tries, setTries] = useState(0);
  const [picking, setPicking] = useState(false); // Change: the AIs again
  const jobId = props.job.jobId;
  const token = props.session.token;
  const onClose = props.onClose;

  useEffect(() => {
    let on = true;
    request<Tailored>(`/tailor/${encodeURIComponent(jobId)}`, token).then(
      (answer) => on && setTailored(answer),
      (err: unknown) => on && setError(errorMessage(err)),
    );
    return () => {
      on = false;
    };
  }, [jobId, token, tries]);

  // Focus moves into the dialog as it opens; Escape closes it.
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const pick = (ai: Ai) => {
    if (!tailored) return;
    copyNow(tailored.prompt);
    const before = props.tailoredIn;
    tailoredJobs.set(jobId, ai);
    props.onSent(ai);
    setPicking(false);
    request(`/tailor/${encodeURIComponent(jobId)}/${ai.toLowerCase()}`, token, "POST").catch((err: unknown) => {
      if (tailoredJobs.get(jobId) !== ai) return;
      tailoredJobs.set(jobId, before);
      props.onSent(before);
      props.session.toast(`This job couldn’t be marked Tailored. ${errorMessage(err)}`);
    });
    props.session.toast(tailored.links.prefilled ? `Opened ${ai} with your prompt.` : `Prompt copied. Paste it in ${ai}.`);
  };

  const apply = (event: MouseEvent<HTMLAnchorElement>) => {
    props.onApply(props.job, event);
    onClose();
  };

  const view = props.tailoredIn && !picking ? "sent" : error && !tailored ? "failed" : "choose";
  const applyUrl = webLink(props.job.applyUrl);
  const prefilled = tailored?.links.prefilled ?? true;
  // The one step left in ChatGPT or Claude: press Enter (tap Send on a phone), or paste first when the prompt was too long
  // for the link.
  const [verb, keyName] = window.matchMedia?.("(pointer:coarse)").matches ? ["tap", "Send"] : ["press", "Enter ⏎"];
  const key = (
    <>
      {verb} <kbd>{keyName}</kbd>
    </>
  );
  return (
    <div className="modal" data-kind="tailor" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby="tl-h" tabIndex={-1} onKeyDown={trapTab}>
        <div id="modal-body">
          <button type="button" className="ibtn tl-x" aria-label="Close" onClick={onClose}>
            <CrossIcon />
          </button>
          <div className="tl-hero">
            <ResumePicture />
          </div>
          <div className="tl-head">
            <h2 id="tl-h">Tailor your resume</h2>
          </div>
          {view === "failed" ? (
            <div className="tl-sent">
              <p role="alert">{error}</p>
              <button
                type="button"
                className="choose"
                onClick={() => {
                  setError("");
                  setTries((n) => n + 1);
                }}
              >
                Try again
              </button>
            </div>
          ) : view === "sent" ? (
            <div className="tl-sent">
              <div className="tl-sent-row">
                <TickIcon />
                <span>
                  <b>Opened in {props.tailoredIn}</b>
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
                  onClick={apply}
                  onAuxClick={(event) => event.button === 1 && apply(event)}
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
                    onAuxClick={(event) => event.button === 1 && pick(ai)}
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

// The resume itself, plain before and written for this job after.
function ResumePicture() {
  return (
    <div className="tl-doc" aria-hidden="true">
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
