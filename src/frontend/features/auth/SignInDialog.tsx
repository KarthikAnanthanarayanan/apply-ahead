import { CrossIcon, GoogleIcon } from "../../project/components/Icons";

export interface SignInState {
  kind: "signin";
  busy: boolean; // on the way to Google
  error: string;
  returning?: boolean; // opened from the header's Log in, not to save a profile
}

// "Log in" from the header, or the first time a profile is saved: with Google, nothing to type. The button
// carries Google's own mark, as its sign-in branding asks.
export function SignInDialog({ state, onGoogle, onClose }: { state: SignInState; onGoogle: () => void; onClose: () => void }) {
  return (
    <>
      <div className="signin-head">
        <h2 id="m-h">{state.returning ? "Log in" : "Sign in to save your profile"}</h2>
        <button type="button" className="ibtn" aria-label="Close" onClick={onClose}>
          <CrossIcon />
        </button>
      </div>
      <div className="signin">
        <button
          type="button"
          className="ghost prov"
          aria-disabled={state.busy || undefined}
          onClick={() => !state.busy && onGoogle()}
          data-autofocus
        >
          <GoogleIcon />
          Continue with Google
        </button>
      </div>
      {state.busy && (
        <p role="status" className="muted small signin-note">
          Taking you to Google…
        </p>
      )}
      {state.error && !state.busy && (
        <p role="alert" className="err small signin-note">
          {state.error}
        </p>
      )}
    </>
  );
}
