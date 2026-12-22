import type { MouseEvent, RefObject } from "react";
import { trapTab } from "../../../lib/trapTab";
import { CrossIcon, LiftArrowIcon, OutIcon, SparkIcon, TickIcon } from "../../components/Icons";

export function TailorDialogView(props: {
  box: RefObject<HTMLDivElement | null>;
  view: "failed" | "sent" | "choose";
  error: string;
  sentTo: string | null;
  links: { chatgpt: string; claude: string; prefilled: boolean } | null; // null while the prompt loads
  applyUrl: string | null;
  onClose: () => void;
  onTryAgain: () => void;
  onChange: () => void;
  onPick: (ai: "ChatGPT" | "Claude") => void;
  onApply: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const links = props.links;
  const prefilled = links?.prefilled ?? true;
  // The one step left in ChatGPT or Claude: press Enter (tap Send on a phone), or paste first when the prompt was too long
  // for the link.
  const [verb, keyName] = window.matchMedia?.("(pointer:coarse)").matches ? ["tap", "Send"] : ["press", "Enter ⏎"];
  const key = (
    <>
      {verb} <kbd>{keyName}</kbd>
    </>
  );
  return (
    <div className="modal" data-kind="tailor" onClick={(event) => event.target === event.currentTarget && props.onClose()}>
      <div ref={props.box} className="dialog" role="dialog" aria-modal="true" aria-labelledby="tl-h" tabIndex={-1} onKeyDown={trapTab}>
        <div id="modal-body">
          <button type="button" className="ibtn tl-x" aria-label="Close" onClick={props.onClose}>
            <CrossIcon />
          </button>
          <div className="tl-hero">
            <ResumePicture />
          </div>
          <div className="tl-head">
            <h2 id="tl-h">Tailor your resume</h2>
          </div>
          {props.view === "failed" ? (
            <div className="tl-sent">
              <p role="alert">{props.error}</p>
              <button type="button" className="choose" onClick={props.onTryAgain}>
                Try again
              </button>
            </div>
          ) : props.view === "sent" ? (
            <div className="tl-sent">
              <div className="tl-sent-row">
                <TickIcon />
                <span>
                  <b>Opened in {props.sentTo}</b>
                  {!prefilled && <i>Paste, then {key} there</i>}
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
                  onClick={props.onApply}
                  onAuxClick={(event) => event.button === 1 && props.onApply(event)}
                >
                  Apply
                  <OutIcon />
                  <span className="sr"> (opens the employer’s site in a new tab)</span>
                </a>
              )}
            </div>
          ) : (
            <>
              <div className="tl-ai" role="group" aria-label="Open with" aria-busy={!links}>
                {(["ChatGPT", "Claude"] as const).map((ai) => (
                  <a
                    key={ai}
                    className={links ? undefined : "is-busy"}
                    href={links ? (ai === "ChatGPT" ? links.chatgpt : links.claude) : undefined}
                    target="_blank"
                    rel="noopener"
                    onClick={() => props.onPick(ai)}
                    onAuxClick={(event) => event.button === 1 && props.onPick(ai)}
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
