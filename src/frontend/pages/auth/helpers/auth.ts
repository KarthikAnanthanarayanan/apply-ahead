import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { config } from "../../../api/config";

// What google and supabase send back after signin/login
export type SignInCallback = { kind: "none" } | { kind: "code" } | { kind: "error"; error: string; description: string };

// What Supabase put in the URL when it sent them back: a code, an error, or nothing
const params = new URLSearchParams(window.location.search);
const error = params.get("error");
export const signInCallback: SignInCallback = error
  ? { kind: "error", error, description: params.get("error_description") ?? "" }
  : params.has("code")
    ? { kind: "code" }
    : { kind: "none" };

// key for see whether supabase saved a signed in user (i..e so after refresh, a user's not signed out)
export const SESSION_KEY_PATTERN = /^sb-.+-auth-token$/;

// gets supabase client (i.e. connection to it)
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
  if (!mayBeSignedIn()) return null; // no need to download Supabase
  const supabase = await loadSupabase();
  const { data } = await supabase.auth.getSession(); // only download supabase to get current session (download once)
  return data.session;
}

export async function freshToken(userId: string | null, token: string): Promise<string> {
  const session = await currentSession().catch(() => null);
  return session?.user.id === userId ? session!.access_token : token; // still same person in that session, use that token, if use the freshly passed in one
}

// Has this browser got a saved sign-in? (It may have expired.)
export function hasStoredSession(): boolean {
  try {
    return Object.keys(localStorage).some((key) => SESSION_KEY_PATTERN.test(key));
  } catch {
    return false; // the browser blocks storage
  }
}

// Signed in, or just back from Google and about to be
export function mayBeSignedIn(): boolean {
  return signInCallback.kind !== "none" || hasStoredSession(); // none means it returned from google and has no errror
}