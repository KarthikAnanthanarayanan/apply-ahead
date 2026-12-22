import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { config } from "../../../api/config";

// What the address said when the page loaded: Google sending someone back with a code, or with an error.
export type SignInCallback = { kind: "none" } | { kind: "code" } | { kind: "error"; error: string; description: string };

// Read before the client starts: it exchanges the code, and the router rewrites the fragment once the app renders.
// Supabase Auth puts a failed sign-in's error in both the query and the fragment; the query wins, as in supabase-js.
const callbackParams = new URLSearchParams(window.location.hash.slice(1));
new URLSearchParams(window.location.search).forEach((value, key) => callbackParams.set(key, value));
const callbackError = callbackParams.get("error") ?? callbackParams.get("error_code") ?? "";
const callbackDescription = callbackParams.get("error_description") ?? "";
export const signInCallback: SignInCallback =
  callbackError || callbackDescription
    ? { kind: "error", error: callbackError, description: callbackDescription }
    : callbackParams.has("code")
      ? { kind: "code" }
      : { kind: "none" };

// supabase-js keeps the session, and the PKCE verifier on the way to Google, under these keys.
export const SESSION_KEY_PATTERN = /^sb-.+-auth-token/;

// The Supabase client is a large download that only someone signing in, or signed in, needs; it's fetched then.
let supabaseClient: Promise<SupabaseClient> | null = null;
export function loadSupabase(): Promise<SupabaseClient> {
  supabaseClient ??= import("@supabase/supabase-js").then(
    ({ createClient }) =>
      createClient(config.supabaseUrl, config.supabaseKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
      }),
    (err: unknown) => {
      supabaseClient = null;
      throw err;
    },
  );
  return supabaseClient;
}

export async function currentSession(): Promise<Session | null> {
  if (!mayBeSignedIn()) return null;
  return (await (await loadSupabase()).auth.getSession()).data.session;
}

export async function freshToken(userId: string | null, token: string): Promise<string> {
  const session = await currentSession().catch(() => null);
  return session?.user.id === userId ? session!.access_token : token;
}

export function hasStoredSession(): boolean {
  try {
    return Object.keys(localStorage).some((key) => /^sb-.+-auth-token$/.test(key));
  } catch {
    return false;
  }
}

// Whether this device may hold a session: a stored one, or the browser just back from Google.
export function mayBeSignedIn(): boolean {
  if (signInCallback.kind !== "none") return true;
  try {
    for (let i = 0; i < localStorage.length; i++) if (SESSION_KEY_PATTERN.test(localStorage.key(i) ?? "")) return true;
  } catch {
    return false; // storage blocked: no session could have been kept
  }
  return false;
}
