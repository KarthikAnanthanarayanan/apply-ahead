import type { SignInCallback } from "../../lib/auth";

// Sentinel errors that we return based on what supabase returns
export const CANCELLED = "Sign-in was cancelled. Continue with Google to try again.";
export const NO_EMAIL =
  "That account didn’t give us a confirmed email address, which your ApplyAhead account needs. Use another Google account.";
export const SIGN_IN_FAILED = "We couldn’t sign you in. Please try again.";

export function callbackProblem(callback: SignInCallback, signedIn: boolean): string | null {
  if (callback.kind === "none" || signedIn) return null;
  if (callback.kind === "code") return SIGN_IN_FAILED; // the code couldn't be exchanged, e.g. it was opened in another browser
  if (/unverified email|getting user email/i.test(callback.description)) return NO_EMAIL; // Email is invalid
  if (callback.error === "access_denied" || /cancel|declined/i.test(callback.description)) return CANCELLED; // glitch error, try again
  return SIGN_IN_FAILED;
}
