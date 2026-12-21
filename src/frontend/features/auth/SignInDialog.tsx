import { CrossIcon, GoogleIcon } from "../../project/components/Icons";

export interface SignInState {
  busy: boolean; // on the way to Google
  error: string;
  returning?: boolean; // opened from the header's Log in, not to save a profile
}

// "Log in" from the header, or the first time a profile is saved: with Google, nothing to type. The button
// carries Google's own mark, as its sign-in branding asks.
export function SignInDialog(props: SignInState & { onGoogle: () => void; onClose: () => void }) {
  return (
    <>
      <div className="signin-head">
        <h2 id="m-h">{props.returning ? "Log in" : "Sign in to save your profile"}</h2>
        <button type="button" className="ibtn" aria-label="Close" onClick={props.onClose}>
          <CrossIcon />
        </button>
      </div>
      <div className="signin">
        <button
          type="button"
          className="ghost prov"
          aria-disabled={props.busy || undefined}
          onClick={() => !props.busy && props.onGoogle()}
          data-autofocus
        >
          <GoogleIcon />
          Continue with Google
        </button>
      </div>
      {props.busy && (
        <p role="status" className="muted small signin-note">
          Taking you to Google…
        </p>
      )}
      {props.error && !props.busy && (
        <p role="alert" className="err small signin-note">
          {props.error}
        </p>
      )}
    </>
  );
}
