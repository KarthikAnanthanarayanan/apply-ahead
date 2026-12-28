import { useEffect, useRef, useState, type ReactNode } from "react";
import { CrossIcon, GoogleIcon } from "../../jobs/components/Icons";

interface SignInProps {
  busy: boolean; // on the way to Google
  error: string;
  fromLogin?: boolean; // opened from the header's Log in, not to save a profile
  onGoogle: () => void;
  onClose: () => void;
}

// The modal that appears when you press login in profile
export function SignInModal(props: SignInProps) {
  return (
    <>
      <div className="signin-head">
        <h2>{props.fromLogin ? "Log in" : "Sign in to save your profile"}</h2>
        <button type="button" className="ibtn" aria-label="Close" onClick={props.onClose}>
          <CrossIcon />
        </button>
      </div>
      <div className="signin">
        <button
          type="button"
          className="ghost prov"
          data-busy={props.busy || undefined}
          onClick={() => !props.busy && props.onGoogle()}
          data-autofocus
        >
          <GoogleIcon />
          Continue with Google
        </button>
      </div>
      {props.busy && <p className="muted small signin-note">Taking you to Google…</p>}
      {props.error && !props.busy && <p className="err small signin-note">{props.error}</p>}
    </>
  );
}

// The box a modal opens in. Escape or a click outside closes it, unless onClose is null.
export function ModalBox(props: { kind: string; closing: boolean; onClose: (() => void) | null; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [openedAt] = useState(Date.now);

  // Focus moves into the box as it opens or changes, so Escape reaches it.
  useEffect(() => {
    const root = box.current;
    if (root) (root.querySelector<HTMLElement>("[data-autofocus]") ?? root).focus({ preventScroll: true });
  }, [props.kind]);

  return (
    <div
      className={`modal${props.closing ? " closing" : ""}`}
      onClick={(event) => {
        if (event.target === event.currentTarget && Date.now() - openedAt > 500) props.onClose?.();
      }}
    >
      <div
        ref={box}
        className="modal-box"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !props.onClose) return;
          event.stopPropagation();
          props.onClose();
        }}
      >
        <div id="modal-body">{props.children}</div>
      </div>
    </div>
  );
}
