import { createClient, type Session } from "@supabase/supabase-js";
import { expect, test as base, type Page } from "@playwright/test";
import { isLocalUrl } from "../../../../src/env/frontend";
import { baseURL, frontendEnv, serverEnv } from "./env";

// Sessions for the e2e user, created server-side through the local Supabase's admin API, so the tests never sign in
// through Google, Microsoft or email. Local only: env.ts refuses a non-local URL before Playwright starts, and this
// checks again before the service-role key is used.
const supabaseUrl = serverEnv.SUPABASE_URL ?? "";
if (!isLocalUrl(supabaseUrl) || serverEnv.APP_ENV === "production") {
  throw new Error(`Refusing to create an e2e session against ${supabaseUrl || "an unset SUPABASE_URL"}: local Supabase only.`);
}
const options = { auth: { autoRefreshToken: false, persistSession: false } };
export const admin = createClient(supabaseUrl, serverEnv.SUPABASE_SERVICE_ROLE_KEY!, options);
const anon = createClient(supabaseUrl, frontendEnv.VITE_SUPABASE_ANON_KEY!, options);

// Every test's browser stays on this machine: a page elsewhere (a job's Apply link, ChatGPT or Claude) is a blank stand-in.
export const test = base.extend<{ stayLocal: null }>({
  stayLocal: [
    async ({ context }, use) => {
      await context.route(/^https?:\/\/(?!(localhost|127\.0\.0\.1)[:/])/, (route) =>
        route.fulfill({ status: 200, contentType: "text/html", body: "<title>Elsewhere</title>" }),
      );
      await use(null);
    },
    { auto: true },
  ],
});

// A new e2e user, deleted (with any resume file) by deleteUser.
export async function createUser(name: string): Promise<{ id: string; email: string }> {
  const email = `e2e-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true, user_metadata: { full_name: "Jack O'Brien" } });
  if (error) throw error;
  return { id: data.user.id, email };
}

export async function deleteUser(id: string): Promise<void> {
  await admin.storage.from("resumes").remove([id]);
  const { error } = await admin.auth.admin.deleteUser(id);
  if (error && !/not.?found/i.test(error.message)) throw error;
}

// A session for the user: the admin API mints a one-time token for them (nothing is sent to them), exchanged straight
// away for a session.
export async function sessionFor(email: string): Promise<Session> {
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (link.error) throw link.error;
  const { data, error } = await anon.auth.verifyOtp({ token_hash: link.data.properties.hashed_token, type: "magiclink" });
  if (error || !data.session) throw error ?? new Error("No session for the e2e user.");
  return data.session;
}

// Opens every page of the test signed in: the session is stored where supabase-js keeps it before the app loads.
export async function storeSession(page: Page, session: Session): Promise<void> {
  const key = `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [key, JSON.stringify(session)] as const);
}

// The API as the browser calls it, through the frontend's origin; with a token, as that user.
export async function callApi<T>(path: string, { token, ...init }: RequestInit & { token?: string } = {}): Promise<T> {
  const auth: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const response = await fetch(`${baseURL}/api${path}`, { ...init, headers: { ...auth, ...(init.headers as Record<string, string>) } });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body as T;
}

// A tab's count as its label shows it: "More roles, 79 jobs" is 79, no count is 0.
export async function tabCount(page: Page, tab: "yours" | "more" | "clicked"): Promise<number> {
  const label = await page.locator(`.tabs [data-tab="${tab}"]`).innerText();
  const count = /(\d+(?:\.\d)?)(k?)/.exec(label);
  return count ? Math.round(Number(count[1]) * (count[2] ? 1000 : 1)) : 0;
}

// Scrolls the list down until it has every one of its jobs, count of them.
export async function scrollToEnd(page: Page, count: number): Promise<void> {
  const cards = page.locator("article.job");
  for (let i = 0; i < 40 && (await cards.count()) < count; i++) {
    await cards.last().scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 2000);
    await page.waitForTimeout(300);
  }
  await expect(cards).toHaveCount(count);
}

// The electrician the tests upload, as a confirmed profile: its roles are ones the local database has embedded already.
export const PROFILE = {
  wanted_roles: ["Electrician", "Leading Hand Electrician"],
  level: "mid",
  years_experience: 8,
  skills: ["Switchboard installation", "Fault finding"],
  education: [],
  experience: [{ title: "Electrician", company: "Stowe Australia", start: "2021", end: null, highlights: ["Lead a crew of 4"] }],
  projects: [],
  contact: { name: "Jack O'Brien" },
  achievements: [],
  certifications: [],
};

// Confirms the profile and waits until its matches are prepared.
export async function confirmProfile(token: string, profile: object = PROFILE): Promise<void> {
  await callApi("/profile/confirm", {
    token,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(profile),
  });
  for (let i = 0; i < 240; i++) {
    const yours = await callApi<{ preparing: boolean; failed: boolean }>("/jobs/yours", { token });
    if (yours.failed) throw new Error("Preparing the e2e user's matches failed.");
    if (!yours.preparing) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("The e2e user's matches took over 2 minutes to prepare.");
}

// Signs in through the app's own Google or Microsoft button, with the provider skipped: the browser goes straight
// back to the page with a code, and the code exchange returns a session created for the user here. From there it's
// the app's real handling of a return. Returns the scopes the app asked the provider for.
export async function signInAs(page: Page, email: string, provider: "Google" | "Microsoft"): Promise<string | null> {
  const session = await sessionFor(email);
  let scopes: string | null = null;
  await page.route("**/auth/v1/authorize**", (route) => {
    const url = new URL(route.request().url());
    scopes = url.searchParams.get("scopes");
    const back = new URL(url.searchParams.get("redirect_to")!);
    back.searchParams.set("code", "e2e");
    return route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
  await page.route("**/auth/v1/token?grant_type=pkce**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(session) }),
  );
  const exchanged = page.waitForResponse("**/auth/v1/token?grant_type=pkce**");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: `Continue with ${provider}` })
    .click();
  await exchanged;
  await page.unroute("**/auth/v1/authorize**");
  await page.unroute("**/auth/v1/token?grant_type=pkce**");
  return scopes;
}
