import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { config } from "../../../api/client";
import { listen } from "../../jobs/helpers/page";
import { readStored, withStore, writeStored } from "./storage";
import type { ConfirmedProfile } from "../../../api/profile";
import type { Filters } from "../../jobs/helpers/filters";

// What google and supabase send back after signin/login
type SignInCallback = { kind: "none" } | { kind: "code" } | { kind: "error"; error: string; description: string };

// What Supabase put in the URL when it sent them back: a code, an error, or nothing
const params = new URLSearchParams(window.location.search);
const error = params.get("error");
export const signInCallback: SignInCallback = error
  ? { kind: "error", error, description: params.get("error_description") ?? "" }
  : params.has("code")
    ? { kind: "code" }
    : { kind: "none" };

// key for see whether supabase saved a signed in user (i..e so after refresh, a user's not signed out)
const SESSION_KEY_PATTERN = /^sb-.+-auth-token$/;

// gets supabase client (i.e. connection to it)
let supabaseClient: Promise<SupabaseClient> | null = null;
export function loadSupabase(): Promise<SupabaseClient> {
  supabaseClient ??= import("@supabase/supabase-js").then(
    ({ createClient }) =>
      createClient(config.supabaseUrl, config.supabaseKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
        global: { fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout?.(15_000) }) },
      }),
    (err: unknown) => {
      supabaseClient = null;
      throw err;
    },
  );
  return supabaseClient;
}

export async function currentSession(): Promise<Session | null> {
  if (!mayBeSignedIn()) return null; // no need to download Supabase
  const supabase = await loadSupabase();
  const { data } = await supabase.auth.getSession(); // only download supabase to get current session (download once)
  return data.session;
}

// issue if expired
export async function freshToken(userId: string | null, token: string): Promise<string> {
  const session = await currentSession().catch(() => null);
  return session?.user.id === userId ? session!.access_token : token; // still same person in that session, use that token, if use the freshly passed in one
}

// Has this browser got a saved sign-in? ( as it It may have expired)
export function hasStoredSession(): boolean {
  try {
    return Object.keys(localStorage).some((key) => SESSION_KEY_PATTERN.test(key));
  } catch {
    return false; // the browser blocks storage
  }
}

// Signed in, or just back from Google and about to be
export function mayBeSignedIn(): boolean {
  return signInCallback.kind !== "none" || hasStoredSession(); // not none means they did come back from google
}

// Follows the signed-in session, here and from signing in on another tab. Supabase loads only when there may be one
export function followSession(
  onSession: (session: Session | null) => void,
  onReady: () => void,
  onError: (error: string) => void,
): () => void {
  let started = false;
  let stopped = false;
  let subscription: { unsubscribe: () => void } | null = null;

  const start = async () => {
    if (started) return; // has effect kicked off
    started = true;
    try {
      const supabase = await loadSupabase(); // supabase conn
      if (stopped) return;
      subscription = supabase.auth.onAuthStateChange((_event, next) => onSession(next)).data.subscription;
      const { data, error } = await supabase.auth.getSession(); // reads the saved login, and refreshes it if it's expired
      if (stopped) return;
      if (error && hasStoredSession()) throw error; // error retrieving the stored details of the user
      onSession(data.session); // change session
      onReady();
    } catch {
      started = false;
      if (!stopped) onError("We couldn’t reach ApplyAhead. Check your connection and try again.");
    }
  };

  if (mayBeSignedIn()) void start();
  const stopListening = listen<StorageEvent>(window, "storage", (event) => {
    if (event.key && SESSION_KEY_PATTERN.test(event.key) && event.newValue) void start();
  });
  return () => {
    stopped = true; // has react cleaned up
    subscription?.unsubscribe();
    stopListening();
  };
}

// Leaves for Google signin
export async function goToGoogle(): Promise<void> {
  const { origin, pathname, hash } = window.location;
  const supabase = await loadSupabase();
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${origin}${pathname}${hash}` },
  });

  if (error) throw error;
}

// Takes Google's error stuff of the address so users aren't blocked everytime
// applyahead.com.au/?code=4f8a2c...#jobs      signed in
// applyahead.com.au/?error=access_denied#jobs  cancelled
export function clearCallbackAddress(): void {
  const address = new URL(window.location.href);
  const before = address.search;
  for (const key of ["code", "error", "error_code", "error_description", "error_uri", "sb"]) address.searchParams.delete(key);
  if (address.search !== before)
    window.history.replaceState(window.history.state, "", `${address.pathname}${address.search}${address.hash}`);
}

export async function signOutHere() {
  await (await loadSupabase()).auth.signOut({ scope: "local" });
}

// Sentinel errors that we return based on what supabase returns
export const CANCELLED = "Sign-in was cancelled. Continue with Google to try again.";
export const NO_EMAIL =
  "That account didn’t give us a confirmed email address, which your ApplyAhead account needs. Use another Google account.";
export const SIGN_IN_FAILED = "We couldn’t sign you in. Please try again.";

// return proper sentinel error
export function callbackProblem(callback: SignInCallback, signedIn: boolean): string | null {
  if (callback.kind === "none" || signedIn) return null;
  if (callback.kind === "code") return SIGN_IN_FAILED; // the code couldn't be exchanged, e.g. it was opened in another browser
  if (/unverified email|getting user email/i.test(callback.description)) return NO_EMAIL; // Email is invalid
  if (callback.error === "access_denied" || /cancel|declined/i.test(callback.description)) return CANCELLED; // glitch error, try again
  return SIGN_IN_FAILED;
}

// What user was doing before google sign in: upload resume | fill out basics | login
export type PendingWork = { kind: "file"; file: File } | { kind: "basics"; draft: ConfirmedProfile } | null;

// What they were doing is stored in session storage and file if exsits is stored in indexedDb
type SignInReturn = { kind: "file"; file: File | null } | { kind: "basics"; draft: ConfirmedProfile } | { kind: "login" }; // like an enum pointer to PendingWork

const KEY = "signInReturn"; // sessionStorage key that SignInReturn is saved under (each user's browser has sep storage so only 1 flag req)
const RESUME = "resume"; // key of the resume in that store; only one is kept at a time for a user (same as sessStorage above)

type KeptResume = { bytes: ArrayBuffer; name: string; type: string };

// save draft (basics) OR resume
export async function saveSignInReturn(work: PendingWork, words: string, filters: Filters): Promise<void> {
  if (work?.kind === "file") {
    const { name, type } = work.file;
    const bytes = await work.file.arrayBuffer().catch(() => null);
    if (bytes) await withStore("readwrite", (store) => store.put({ bytes, name, type }, RESUME)).catch(() => {});
  }
  const pending = work?.kind === "file" ? { kind: "file" } : (work ?? { kind: "login" });
  writeStored("session", KEY, JSON.stringify({ ...pending, words, filters }));
}

export function searchBeforeSignIn(): { words: string; filters: Filters } | null {
  return readStored("session", KEY);
}

// Get stored then delete data
export async function takeSignInReturn(): Promise<SignInReturn | null> {
  // { kind: "basics", draft: { wanted_roles, skills, ... } }
  const saved = readStored<SignInReturn>("session", KEY); // get profile hand-written
  writeStored("session", KEY, null); // delete profile

  // { name: "resume.pdf", type: "application/pdf", bytes }
  const kept = await withStore<KeptResume | undefined>("readonly", (store) => store.get(RESUME)).catch(() => undefined); // get resume
  const file = kept && new File([kept.bytes], kept.name, { type: kept.type }); // make file a nice format
  await withStore("readwrite", (store) => store.delete(RESUME)).catch(() => {}); // delete resume

  return saved?.kind === "file" ? { kind: "file", file: file ?? null } : saved;
}
