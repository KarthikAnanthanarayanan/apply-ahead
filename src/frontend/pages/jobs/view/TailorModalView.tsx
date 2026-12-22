import type { RefObject } from "react";
import type { TailorAi } from "../../../api/jobs";
import { trapTab } from "../helpers/trapTab";
import { CrossIcon, LiftArrowIcon, OutIcon, SparkIcon, TickIcon } from "../components/Icons";
import type { Tailored } from "../components/TailorModal";

export const AI_LABELS: Record<TailorAi, string> = { chatgpt: "ChatGPT", claude: "Claude" };

export function TailorModalView(props: {
  box: RefObject<HTMLDivElement | null>;
  view: "failed" | "sent" | "choose";
  error: string;
  sentTo: TailorAi | null;
  links: Tailored | null; // null while the prompt loads
  applyUrl: string | null;
  onClose: () => void;
  onTryAgain: () => void;
  onChange: () => void;
  onPick: (ai: TailorAi) => void;
  onApply: () => void;
}) {
  const links = props.links;
  // The one step left in ChatGPT or Claude: press Enter (tap Send on a phone).
  const [verb, keyName] = window.matchMedia?.("(pointer:coarse)").matches ? ["tap", "Send"] : ["press", "Enter ⏎"];
  const key = (
    <>
      {verb} <kbd>{keyName}</kbd>
    </>
  );
  return (
    <div className="modal" data-kind="tailor" onClick={(event) => event.target === event.currentTarget && props.onClose()}>
      <div ref={props.box} className="modal-box" tabIndex={-1} onKeyDown={trapTab}>
        <div id="modal-body">
          <button type="button" className="ibtn tl-x" onClick={props.onClose}>
            <CrossIcon />
          </button>
          <div className="tl-hero">
            <ResumePicture />
          </div>
          <div className="tl-head">
            <h2>Tailor your resume</h2>
          </div>
          {props.view === "failed" ? (
            <div className="tl-sent">
              <p>{props.error}</p>
              <button type="button" className="choose" onClick={props.onTryAgain}>
                Try again
              </button>
            </div>
          ) : props.view === "sent" ? (
            <div className="tl-sent">
              <div className="tl-sent-row">
                <TickIcon />
                <span>
                  <b>Opened in {props.sentTo && AI_LABELS[props.sentTo]}</b>
                </span>
                <button type="button" className="tl-again" onClick={props.onChange}>
                  Change
                </button>
              </div>
              {props.applyUrl && (
                <a
                  className="choose tl-apply"
                  href={props.applyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => (event.detail > 1 ? event.preventDefault() : props.onApply())}
                  onAuxClick={(event) => event.button === 1 && props.onApply()}
                >
                  Apply
                  <OutIcon />
                </a>
              )}
            </div>
          ) : (
            <>
              <div className="tl-ai">
                {(["chatgpt", "claude"] as const).map((ai) => (
                  <a
                    key={ai}
                    className={links ? undefined : "is-busy"}
                    href={links ? links[ai] : undefined}
                    target="_blank"
                    rel="noopener"
                    onClick={() => props.onPick(ai)}
                    onAuxClick={(event) => event.button === 1 && props.onPick(ai)}
                  >
                    {AI_LABELS[ai]}
                    <OutIcon />
                  </a>
                ))}
              </div>
              <p className="tl-hint">Then {key}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// The resume itself, plain before and written for this job after.
function ResumePicture() {
  return (
    <div className="tl-doc">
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
