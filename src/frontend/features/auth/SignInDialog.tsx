import { CrossIcon, GoogleIcon } from "../../project/components/Icons";

export interface SignInState {
  busy: boolean; // on the way to Google
  error: string;
  returning?: boolean; // opened from the header's Log in, not to save a profile
}

// "Log in" from the header, or the first time a profile is saved: with Google, nothing to type. The button
// carries Google's own mark, as its sign-in branding asks.
export function SignInDialog({ busy, error, returning, onGoogle, onClose }: SignInState & { onGoogle: () => void; onClose: () => void }) {
  return (
    <>
      <div className="signin-head">
        <h2 id="m-h">{returning ? "Log in" : "Sign in to save your profile"}</h2>
        <button type="button" className="ibtn" aria-label="Close" onClick={onClose}>
          <CrossIcon />
        </button>
      </div>
      <div className="signin">
        <button
          type="button"
          className="ghost prov"
          aria-disabled={busy || undefined}
          onClick={() => !busy && onGoogle()}
          data-autofocus
        >
          <GoogleIcon />
          Continue with Google
        </button>
      </div>
      {busy && (
        <p role="status" className="muted small signin-note">
          Taking you to Google…
        </p>
      )}
      {error && !busy && (
        <p role="alert" className="err small signin-note">
          {error}
        </p>
      )}
    </>
  );
}
