import { deflateRawSync } from "node:zlib";
import { expect, type Page, type Route } from "@playwright/test";
import {
  admin,
  callApi,
  confirmProfile,
  createUser,
  deleteUser,
  PROFILE,
  scrollToEnd,
  sessionFor,
  signInAs,
  storeSession,
  tabCount,
  test,
} from "./session";

// A made-up resume for the tests to upload and parse.
const RESUME_TEXT = `Jack O'Brien
A-Grade Electrician | Ipswich QLD | 0400 555 303 | jack.obrien.sparky@example.com

SUMMARY
Licensed electrician (QLD Electrical Licence 123456) with 8 years in commercial and industrial work since finishing my apprenticeship. Looking for a leading hand or senior electrician role in Brisbane's west.

EXPERIENCE
Electrician / Leading Hand, Stowe Australia, Brisbane (2021 - present)
- Lead a crew of 4 on commercial fit-outs up to $3M, including the Springfield Central office tower
- Install and test switchboards, LV distribution and emergency lighting to AS/NZS 3000
- Mentor 2 apprentices through their Cert III
Electrician, Ipswich Electrical Services (2018 - 2021)
- Domestic and light commercial installs, solar PV connections and fault finding
Apprentice Electrician, Ipswich Electrical Services (2014 - 2018)

QUALIFICATIONS
Certificate III in Electrotechnology Electrician (UEE30811), TAFE Queensland, 2018
QLD Electrical Licence (unrestricted)
White Card, Working at Heights, EWP licence (yellow card), Confined Spaces
LVR and CPR (renewed 2025)
Testing and tagging

SKILLS
Switchboard installation, cable pulling and termination, PLC basics (Allen-Bradley), fault finding, reading drawings, solar PV, data cabling (Cat6)

Driver licence: Open QLD C class, own tools and ute.`;

let email = "";
let userId: string | null = null;

test.beforeAll(async ({}, testInfo) => {
  email = `e2e-journey-${testInfo.project.name}-${Date.now()}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (error) throw error;
  userId = data.user.id;
});

test.afterAll(async () => {
  if (!userId) return;
  const { error: removeError } = await admin.storage.from("resumes").remove([userId]);
  if (removeError) throw removeError;
  const { error } = await admin.auth.admin.deleteUser(userId);
  userId = null;
  if (error && !/not.?found/i.test(error.message)) throw error;
});

// What the user did with the job, as recorded for retraining (job_matches' feedback), once the API has written it:
// outcome 1 applied, 0 otherwise (seen, or an apply taken back), as retraining reads it.
async function feedbackOf(jobId: string) {
  const { data, error } = await admin
    .from("job_matches")
    .select("job_id, best_pos, seen_count, applied_at")
    .eq("user_id", userId!)
    .not("feedback_at", "is", null);
  if (error) throw error;
  const rows = data.map(({ applied_at, ...r }) => ({ ...r, outcome: applied_at ? 1 : 0 }));
  return { row: rows.find((r) => r.job_id === jobId) ?? null, seen: rows.filter((r) => r.seen_count > 0).length };
}

// Apply opens the job's page in a new tab and moves the job to Applied.
async function applyFirst(page: Page) {
  const opened = page.context().waitForEvent("page");
  await page
    .locator("article.job")
    .first()
    .getByRole("link", { name: /^Apply/ })
    .click();
  await (await opened).close();
  await page.bringToFront(); // back on ApplyAhead, the card moves
}

// Against the real local API, worker, database and Gemini (the resume parse and the embeddings when the profile is
// confirmed); confirming scores the matches. Moving a job shows at once, and what the user sees and does is recorded.
test("a visitor browses, signs in, adds a resume, gets scored matches, clicks Apply and moves the job back, edits the profile, signs out and logs in again", async ({
  page,
}) => {
  const nav = page.getByRole("navigation", { name: "Main" });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();
  await expect(page.locator("article.job").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^See score for/ }).first()).toBeVisible();

  await nav.getByRole("button", { name: "Why you’re ahead" }).click();
  await expect(page.getByRole("heading", { name: "How we shortlist jobs" })).toBeVisible();
  await expect(page.locator(".stat b").first()).not.toHaveText("—");
  await nav.getByRole("button", { name: "Jobs" }).click();

  // The prompt is shorter on phones, so the box is found by its label, which every size shares.
  const searchBox = page.getByRole("searchbox", { name: /Search by role or company/ });
  await searchBox.fill("electrician");
  await searchBox.press("Enter"); // the search runs on Enter, not as the user types
  await expect(page.locator("article.job h3").first()).toContainText(/electrician/i);
  await searchBox.fill("");

  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Create profile" }).click();
  await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();
  const writer = await page.context().newPage();
  await writer.setContent(`<pre style="font: 12px/1.4 sans-serif; white-space: pre-wrap"></pre>`);
  await writer.locator("pre").evaluate((el, value) => (el.textContent = value), RESUME_TEXT);
  const pdf = await writer.pdf({ format: "A4" });
  await writer.close();
  await page.locator('input[type="file"]').first().setInputFiles({ name: "jack-obrien.pdf", mimeType: "application/pdf", buffer: pdf });

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Sign in to save your profile" })).toBeVisible();
  for (let i = 0; i < 8; i++) await page.keyboard.press("Tab");
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  await expect(dialog.getByRole("button", { name: /^Continue with/ })).toHaveText(["Continue with Google"]);
  // Back from Google, the page reloads signed in, and the resume chosen before signing in is read.
  await signInAs(page, email);

  await expect(dialog.getByRole("heading", { name: "Reading your resume" })).toBeVisible();
  await expect(page.locator(".fbar")).toContainText("Looks right?", { timeout: 3 * 60 * 1000 });
  await expect(page.locator(".phead").getByText("Replace", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Find my matches" }).click();
  await expect(page).toHaveURL(/#jobs$/);
  await expect(page.getByRole("img", { name: /Match score \d+ out of 100/ }).first()).toBeVisible({ timeout: 8 * 60 * 1000 });
  await expect(page.locator(".scan")).toHaveCount(0, { timeout: 8 * 60 * 1000 }); // the matches prepared

  const inYours = (await page.locator("article.job").count()) > 0;
  if (!inYours) await page.getByRole("tab", { name: "More roles" }).click();
  await page.waitForTimeout(1_000); // the top jobs on screen long enough to count as seen
  const firstTitle = (await page.locator("article.job h3").first().textContent())!;
  const firstId = (await page.locator("article.job").first().getAttribute("data-id"))!;
  await applyFirst(page);
  const toast = page.getByRole("status").filter({ hasText: "Saved to Applied." });
  await expect(toast).toBeVisible();
  // By its id: other jobs can have the same title ("Electrician").
  await expect(page.locator(`article.job[data-id="${firstId}"]`)).toHaveCount(0, { timeout: 1_500 });
  await page.getByRole("tab", { name: "Applied" }).click(); // leaving Yours sends the jobs seen there
  await expect
    .poll(async () => feedbackOf(firstId))
    .toMatchObject({ row: { outcome: 1, best_pos: inYours ? 1 : null }, ...(inYours ? {} : { seen: 0 }) });
  if (inYours) await expect.poll(async () => (await feedbackOf(firstId)).seen).toBeGreaterThan(0);
  const clicked = page.locator("article.job").first();
  await expect(clicked).toHaveAttribute("data-id", firstId);
  await expect(clicked.locator("h3")).toHaveText(firstTitle);
  await expect(clicked).toContainText(/Applied \d{1,2} [A-Z][a-z]{2}/);
  await clicked.getByRole("button", { name: "Move back" }).click();
  await expect(page.getByRole("heading", { name: "Nothing applied to yet" })).toBeVisible({ timeout: 1_000 });
  await expect.poll(async () => (await feedbackOf(firstId)).row?.outcome).toBe(0);

  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Your profile" }).click();
  await expect(page.locator(".fbar")).toHaveCount(0);
  // A level other than the one read from the resume (an electrician who supervises may already be Senior).
  const level = page.getByRole("radiogroup", { name: "Level" });
  const senior = level.getByRole("radio", { name: "Senior" });
  await level.getByRole("radio", { name: (await senior.getAttribute("aria-checked")) === "true" ? "Mid" : "Senior" }).click();
  await page.getByRole("button", { name: "Save and rescore" }).click();
  await expect(page).toHaveURL(/#jobs$/); // Jobs opens on Yours, matching again
  await expect(page.getByRole("tab", { name: "Yours" })).toHaveAttribute("aria-selected", "true");

  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Signed out." })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();

  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Log in" }).click();
  await expect(dialog.getByRole("heading", { name: "Log in" })).toBeVisible();
  await signInAs(page, email);
  await expect(page.getByRole("status").filter({ hasText: `Signed in as ${email}.` })).toBeVisible();
  // The headline settles on the shortlist once the profile is loaded.
  await expect(page.getByRole("heading", { level: 1, name: "Your shortlist is ready" })).toBeVisible({ timeout: 8 * 60 * 1000 });
});

// A visitor, never signed in.

test("More roles pages to the end of a search with no repeats or gaps, and its count is the list's length", async ({ page }) => {
  const pages: string[] = [];
  for (let cursor: string | null = "", at = 0; cursor !== null && at < 10; at++) {
    const feed: { jobs: { jobId: string }[]; nextCursor: string | null } = await callApi<{
      jobs: { jobId: string }[];
      nextCursor: string | null;
    }>(`/jobs/more?q=electrician${cursor ? `&cursor=${cursor}` : ""}`);
    pages.push(...feed.jobs.map((job) => job.jobId));
    cursor = feed.nextCursor;
  }
  expect(pages.length).toBeGreaterThan(30); // more than one page

  await page.goto("/");
  const search = page.getByRole("searchbox", { name: /Search by role or company/ });
  await search.fill("electrician");
  await search.press("Enter");
  await expect.poll(() => tabCount(page, "more")).toBe(pages.length);
  await scrollToEnd(page, pages.length);
  expect(await page.locator("article.job").evaluateAll((cards) => cards.map((card) => card.getAttribute("data-id")))).toEqual(pages);
});

test("the search runs on Enter, not as the visitor types, and emptying the box shows every job again", async ({ page }) => {
  const searched: string[] = [];
  page.on("request", (request) => {
    const q = new URL(request.url()).searchParams.get("q");
    if (request.url().includes("/api/jobs/more") && q) searched.push(q);
  });
  await page.goto("/");
  await expect(page.locator("article.job").first()).toBeVisible();
  const all = await tabCount(page, "more");
  const search = page.getByRole("searchbox", { name: /Search by role or company/ });
  await search.pressSequentially("electrician", { delay: 30 });
  await page.waitForTimeout(800);
  expect(searched).toEqual([]);
  await search.press("Enter");
  await expect.poll(() => searched).toEqual(["electrician"]);
  await expect(page.locator("article.job h3").first()).toContainText(/electrician/i);
  expect(await tabCount(page, "more")).toBeLessThan(all);
  await search.fill("");
  await expect.poll(() => tabCount(page, "more")).toBe(all);
  await expect(page.locator("article.job h3").first()).not.toContainText(/electrician/i);

  // The arrow button searches too.
  await search.fill("electrician");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator("article.job h3").first()).toContainText(/electrician/i);
  await search.fill("zzqqxxnothing");
  await search.press("Enter");
  await expect(page.getByRole("heading", { name: "Nothing matches that search" })).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(search).toHaveValue("");
  await expect.poll(() => tabCount(page, "more")).toBe(all);
});

// Each filter (one with under 1,000 jobs, so the tab shows its count in full): the tab counts what the API counts, every card shown passes it, and clearing it brings every job back.
for (const { group, chip, query, passes } of [
  { group: "Location", chip: "NT", query: "state=NT", passes: /\b(NT|Northern Territory)\b|Remote/ },
  { group: "Work mode", chip: "Remote", query: "mode=remote", passes: /Remote/ },
  { group: "Job type", chip: "Casual", query: "type=casual", passes: /Casual/ },
]) {
  test(`the ${group} filter ${chip}`, async ({ page }) => {
    const { total } = await callApi<{ total: number }>(`/jobs/more?${query}`);
    await page.goto("/");
    await expect(page.locator("article.job").first()).toBeVisible();
    const all = await tabCount(page, "more");
    const filters = page.getByRole("button", { name: /^Filters/ });
    await filters.click();
    const panel = page.getByRole("group", { name: "Filter jobs" });
    await panel.getByRole("group", { name: group }).getByRole("button", { name: chip, exact: true }).click();
    await expect(filters).toHaveAccessibleName("Filters, 1 on");
    await expect.poll(() => tabCount(page, "more")).toBe(total);
    await expect(panel.getByRole("status")).toHaveText(`${total} jobs shown`);
    const cards = page.locator("article.job");
    await expect(cards.first()).toBeVisible();
    for (const text of await cards.allInnerTexts()) expect(text).toMatch(passes);
    await panel.getByRole("button", { name: "Clear filters" }).click();
    await expect(filters).toHaveAccessibleName("Filters");
    await expect.poll(() => tabCount(page, "more")).toBe(all);
  });
}

test("Yours shows a visitor what a profile gets them, and leads to Add your profile", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Yours" }).click();
  await expect(page.getByRole("heading", { name: "See which jobs are yours" })).toBeVisible();
  await page.getByRole("tabpanel").getByRole("button", { name: "Add your profile" }).click();
  await expect(page).toHaveURL(/#profile$/);
  await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();
});

test("Tailor and See score lead a visitor to Add your profile, where saving one asks them to sign in", async ({ page }) => {
  await page.goto("/");
  const card = page.locator("article.job").first();
  await card.getByRole("button", { name: /^Tailor your resume/ }).click();
  await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Jobs" }).click();
  await page
    .locator("article.job")
    .first()
    .getByRole("button", { name: /^See score for/ })
    .click();
  await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();

  await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
  await page.getByRole("button", { name: "Create my profile" }).click();
  await expect(page.getByRole("alert")).toHaveText("Add at least one role first");
  const role = page.getByRole("textbox", { name: "Roles" });
  await role.fill("Electrician");
  await role.press("Enter");
  await page.getByRole("button", { name: "Create my profile" }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Sign in to save your profile" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Apply opens the job and keeps it in Applied on this device, and Move back returns it", async ({ page }) => {
  await page.goto("/");
  // A search, so the tab shows its count in full.
  const search = page.getByRole("searchbox", { name: /Search by role or company/ });
  await search.fill("electrician");
  await search.press("Enter");
  await expect(page.locator("article.job h3").first()).toContainText(/electrician/i);
  const first = page.locator("article.job").first();
  await expect(first).toBeVisible();
  const more = await tabCount(page, "more");
  const jobId = (await first.getAttribute("data-id"))!;
  const href = (await first.getByRole("link", { name: /^Apply/ }).getAttribute("href"))!;
  const opened = page.context().waitForEvent("page");
  await first.getByRole("link", { name: /^Apply/ }).click();
  const jobPage = await opened;
  expect(jobPage.url()).toBe(href);
  await jobPage.close();
  await page.bringToFront(); // back on ApplyAhead, the card moves
  await expect(page.getByRole("status").filter({ hasText: "Saved to Applied." })).toBeVisible();
  await expect(page.locator(`article.job[data-id="${jobId}"]`)).toHaveCount(0);
  await expect.poll(() => tabCount(page, "clicked")).toBe(1);
  expect(await tabCount(page, "more")).toBe(more - 1);

  await page.reload();
  await search.fill("electrician");
  await search.press("Enter");
  await expect(page.locator("article.job h3").first()).toContainText(/electrician/i);
  await expect(page.locator(`article.job[data-id="${jobId}"]`)).toHaveCount(0);
  await expect.poll(() => tabCount(page, "clicked")).toBe(1);
  await page.getByRole("tab", { name: /Applied/ }).click();
  const applied = page.locator(`article.job[data-id="${jobId}"]`);
  await expect(applied).toContainText(/Applied \d{1,2} [A-Z][a-z]{2}/);
  await applied.getByRole("button", { name: /^Move back/ }).click();
  await expect(page.getByRole("heading", { name: "Nothing matches that search" })).toBeVisible();
  expect(await tabCount(page, "clicked")).toBe(0);
  expect(await tabCount(page, "more")).toBe(more);
  await page.getByRole("tab", { name: /More roles/ }).click();
  await expect(page.locator(`article.job[data-id="${jobId}"]`)).toBeVisible();
});

// Signed in with a confirmed profile, its matches prepared.

const madeUsers: string[] = [];
test.afterEach(async () => {
  for (const id of madeUsers.splice(0)) await deleteUser(id);
});

// A new user with the electrician's profile confirmed and matched, signed in on the page; returns their token.
async function matchedUser(page: Page): Promise<string> {
  const user = await createUser("matched");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await confirmProfile(session.access_token);
  await storeSession(page, session);
  return session.access_token;
}

// Every job id of a list, page by page from the API, as the app would show them all.
async function everyId(path: string, token?: string): Promise<string[]> {
  const ids: string[] = [];
  for (let cursor: string | null = "", at = 0; cursor !== null && at < 20; at++) {
    const page: { jobs?: { jobId: string }[]; matches?: { jobId: string }[]; nextCursor: string | null } = await callApi(
      `${path}${path.includes("?") ? "&" : "?"}${cursor ? `cursor=${cursor}` : ""}`,
      { token },
    );
    ids.push(...(page.jobs ?? page.matches ?? []).map((job) => job.jobId));
    cursor = page.nextCursor;
  }
  return ids;
}

const shownIds = (page: Page) => page.locator("article.job").evaluateAll((cards) => cards.map((card) => card.getAttribute("data-id")));

async function searchFor(page: Page, words: string) {
  await expect(page.locator("article.job").first()).toBeVisible(); // signed in by now: the box isn't swapped as it's typed in
  const search = page.getByRole("searchbox", { name: /Search by role or company/ });
  await search.fill(words);
  const answered = page.waitForResponse((response) => new URL(response.url()).searchParams.get("q") === words);
  await search.press("Enter");
  await answered;
  await expect(page.locator("article.job h3").first()).toContainText(new RegExp(words, "i"));
}

test("Yours, More roles and Applied each page to the end with no repeats or gaps, and each tab counts its list", async ({ page }) => {
  const token = await matchedUser(page);
  const top = await everyId("/jobs/yours", token);
  for (const jobId of top.slice(0, 2)) await callApi(`/jobs/${jobId}/applied`, { token, method: "POST" });
  await expect.poll(async () => (await everyId("/jobs/yours", token)).length).toBeGreaterThanOrEqual(Math.min(top.length, 250));
  const [yours, applied, more] = await Promise.all([
    everyId("/jobs/yours", token),
    everyId("/jobs/applied", token),
    everyId("/jobs/more?q=electrician", token),
  ]);
  expect(applied).toEqual(top.slice(0, 2).reverse());

  await page.goto("/");
  await expect(page.getByRole("tab", { name: /Yours/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("article.job").first()).toBeVisible();
  expect(await tabCount(page, "yours")).toBe(yours.length);
  await scrollToEnd(page, yours.length);
  expect(await shownIds(page)).toEqual(yours);
  await page.getByRole("tab", { name: /Applied/ }).click();
  await expect(page.locator("article.job")).toHaveCount(2);
  expect(await shownIds(page)).toEqual(applied);
  expect(await tabCount(page, "clicked")).toBe(2);
  await page.getByRole("tab", { name: /More roles/ }).click();
  await searchFor(page, "electrician");
  await expect.poll(() => tabCount(page, "more")).toBe(more.length);
  await scrollToEnd(page, more.length);
  expect(await shownIds(page)).toEqual(more);
});

test("Apply and Move back move a job between Yours, More roles and Applied at once, the counts follow, and a failed save rolls back", async ({
  page,
}) => {
  await matchedUser(page);
  await page.goto("/");
  await searchFor(page, "electrician"); // every tab's count in full
  const counts = async () => ({
    yours: await tabCount(page, "yours"),
    more: await tabCount(page, "more"),
    applied: await tabCount(page, "clicked"),
  });
  const before = await counts();
  const apply = async (moves = true) => {
    const card = page.locator("article.job").first();
    const jobId = (await card.getAttribute("data-id"))!;
    const opened = page.context().waitForEvent("page");
    await card.getByRole("link", { name: /^Apply/ }).click();
    await (await opened).close();
    await page.bringToFront();
    if (moves) await expect(page.locator(`article.job[data-id="${jobId}"]`)).toHaveCount(0);
    return jobId;
  };

  // From Yours: the server agrees after a reload.
  const saved = page.waitForResponse((response) => response.url().endsWith("/applied") && response.request().method() === "POST");
  let jobId = await apply();
  expect(await counts()).toEqual({ ...before, yours: before.yours - 1, applied: 1 });
  await saved;
  await page.reload();
  await expect(page.getByRole("searchbox", { name: /Search by role or company/ })).toHaveValue("electrician");
  await expect.poll(counts).toEqual({ ...before, yours: before.yours - 1, applied: 1 });

  // From More roles, and moved back from Applied.
  await page.getByRole("tab", { name: /More roles/ }).click();
  jobId = await apply();
  expect(await counts()).toEqual({ ...before, yours: before.yours - 1, more: before.more - 1, applied: 2 });
  await page.getByRole("tab", { name: /Applied/ }).click();
  await page
    .locator(`article.job[data-id="${jobId}"]`)
    .getByRole("button", { name: /^Move back/ })
    .click();
  await expect(page.locator(`article.job[data-id="${jobId}"]`)).toHaveCount(0);
  await page.getByRole("tab", { name: /More roles/ }).click();
  await expect(page.locator(`article.job[data-id="${jobId}"]`)).toBeVisible();
  await expect.poll(counts).toEqual({ ...before, yours: before.yours - 1, applied: 1 });

  // The save fails: the job goes back to Yours and the toast says why.
  await page.route("**/api/jobs/*/applied", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "Something went wrong. Please try again." }),
    }),
  );
  await page.getByRole("tab", { name: /Yours/ }).click();
  const yoursNow = await counts();
  jobId = await apply(false); // it leaves and comes straight back
  await expect(page.getByRole("status").filter({ hasText: "Something went wrong. Please try again." })).toBeVisible();
  await expect(page.locator(`article.job[data-id="${jobId}"]`)).toBeVisible();
  await expect.poll(counts).toEqual(yoursNow);
});

test("How's count of jobs shortlisted is the number in Yours, leaving out the jobs applied to", async ({ page }) => {
  const token = await matchedUser(page);
  const shortlisted = page.locator(".stat").filter({ hasText: "shortlisted for you" }).locator("b");
  const top = await everyId("/jobs/yours", token);
  await callApi(`/jobs/${top[0]}/applied`, { token, method: "POST" });
  await page.goto("/#how");
  await expect(shortlisted).toHaveText((await everyId("/jobs/yours", token)).length.toLocaleString("en-AU"));
});

test("Tailor opens ChatGPT or Claude with the prompt, and the job stays Tailored after a reload until it's undone", async ({ page }) => {
  const token = await matchedUser(page);
  await page.goto("/");
  const card = page.locator("article.job").first();
  const jobId = (await card.getAttribute("data-id"))!;
  await card.getByRole("button", { name: /^Tailor your resume for/ }).click();
  const dialog = page.getByRole("dialog", { name: "Tailor your resume" });
  const { prompt } = await callApi<{ prompt: string }>(`/tailor/${jobId}`, { token });
  for (const [ai, site] of [
    ["ChatGPT", "https://chatgpt.com/?q="],
    ["Claude", "https://claude.ai/new?q="],
  ] as const) {
    const href = (await dialog.getByRole("link", { name: new RegExp(`^${ai} , opens with your prompt`) }).getAttribute("href"))!;
    expect(href.startsWith(site)).toBe(true);
    expect(new URL(href).searchParams.get("q")).toBe(prompt);
  }
  await expect(dialog.getByText(/^Then (press Enter ⏎|tap Send)$/)).toBeVisible();
  const opened = page.context().waitForEvent("page");
  await dialog.getByRole("link", { name: /^Claude/ }).click();
  expect((await opened).url()).toContain("https://claude.ai/new?q=");
  await (await opened).close();
  await page.bringToFront();
  await expect(page.getByRole("status").filter({ hasText: "Opened Claude with your prompt." })).toBeVisible();
  await expect(dialog.getByText("Opened in Claude")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(card.getByRole("button", { name: /^Resume tailored for/ })).toBeVisible();

  await page.reload();
  const tailored = page.locator(`article.job[data-id="${jobId}"]`);
  await expect(tailored.getByRole("button", { name: /^Resume tailored for/ })).toBeVisible();

  await tailored.getByRole("button", { name: /^Undo tailor/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Tailoring undone." })).toBeVisible();
  await page.reload();
  await expect(tailored.getByRole("button", { name: /^Tailor your resume for/ })).toBeVisible();
});

test("a profile too long for a link still opens ChatGPT and Claude with the prompt in", async ({ page }) => {
  const user = await createUser("long");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  const highlight =
    "Ran the electrical fit-out of a commercial tower, from switchboards and LV distribution to emergency lighting and testing to AS/NZS 3000, with a crew of four. ";
  await confirmProfile(session.access_token, {
    ...PROFILE,
    experience: Array.from({ length: 12 }, (_, at) => ({
      ...PROFILE.experience[0],
      start: String(2000 + at),
      highlights: Array(6).fill(highlight),
    })),
  });
  await storeSession(page, session);
  await page.goto("/");
  await page
    .locator("article.job")
    .first()
    .getByRole("button", { name: /^Tailor your resume for/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Tailor your resume" });
  for (const [ai, start] of [
    ["ChatGPT", "https://chatgpt.com/?q="],
    ["Claude", "https://claude.ai/new?q="],
  ] as const) {
    const href = (await dialog.getByRole("link", { name: new RegExp(`^${ai} ?, opens with your prompt`) }).getAttribute("href"))!;
    expect(href.startsWith(start) && href.length - start.length <= 16_000 && href.includes("Ran+the+electrical+fit-out"), ai).toBe(true);
  }
  await expect(dialog.getByText(/^Then (press Enter ⏎|tap Send)$/)).toBeVisible();
  const opened = page.context().waitForEvent("page");
  await dialog.getByRole("link", { name: /^ChatGPT/ }).click();
  await (await opened).close();
  await page.bringToFront();
  await expect(page.getByRole("status").filter({ hasText: "Opened ChatGPT with your prompt." })).toBeVisible();
  await expect(dialog.getByText("Opened in ChatGPT")).toBeVisible();
});

// Signed in, adding a resume.

// A Word (.docx) file of the given lines: a zip whose word/document.xml holds a paragraph for each.
function docxOf(lines: string[]): Buffer {
  const name = Buffer.from("word/document.xml");
  const paragraphs = lines.map(
    (line) => `<w:p><w:r><w:t xml:space="preserve">${line.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</w:t></w:r></w:p>`,
  );
  const content = Buffer.from(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.join("")}</w:body></w:document>`,
  );
  const data = deflateRawSync(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(8, 10);
  entry.writeUInt32LE(data.length, 20);
  entry.writeUInt32LE(content.length, 24);
  entry.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(entry.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, entry, name, end]);
}

// Signed in with no profile yet, on Create profile.
async function onAddProfile(page: Page) {
  const user = await createUser("upload");
  madeUsers.push(user.id);
  await storeSession(page, await sessionFor(user.email));
  await page.goto("/#profile");
  await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();
}

const finishBanner = (page: Page) => page.getByRole("status").filter({ hasText: "Finish your profile by uploading your resume" });

// A visitor who has logged in with Google, with no profile yet: on Create profile, the banner up.
async function loggedInWithNoProfile(page: Page) {
  const user = await createUser("login");
  madeUsers.push(user.id);
  await page.goto("/#profile");
  await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
  await page.locator("#b-role").fill("Electrician");
  await page.locator("#b-role").press("Enter");
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Log in" }).click();
  await signInAs(page, user.email);
  await expect(finishBanner(page)).toBeVisible();
}

test("logging in with no profile asks for a resume, and the banner stays through tab switches and refreshes until they sign out", async ({
  page,
}) => {
  await loggedInWithNoProfile(page);
  await expect(page.locator(".nudge-upload .welcome .upl")).toBeVisible(); // Choose your resume pulses
  await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();
  await expect(page.locator("#basics")).toContainText("Electrician");
  await expect(page.getByRole("button", { name: /Account menu/ })).toBeVisible(); // still signed in

  const other = await page.context().newPage();
  await other.goto("about:blank");
  await page.bringToFront();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(500);
  await expect(finishBanner(page)).toBeVisible();
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await expect(page.getByRole("button", { name: /Account menu/ })).toBeVisible();
    await expect(finishBanner(page)).toBeVisible();
  }
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Jobs" }).click();
  await expect(page.locator("article.job").first()).toBeVisible();
  await page.goBack();
  await expect(finishBanner(page)).toBeVisible();

  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Create profile" }).click();
  await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();
  await expect(finishBanner(page)).toHaveCount(0);
});

test("a resume uploaded after logging in with no profile is read without signing in again, and confirming it ends the banner", async ({
  page,
}) => {
  await loggedInWithNoProfile(page);
  const authorized: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/auth/v1/authorize")) authorized.push(request.url());
  });
  await upload(page, {
    name: "jack-obrien.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: docxOf(RESUME_TEXT.split("\n")),
  });
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Reading your resume" })).toBeVisible();
  await expect(page.locator(".fbar")).toContainText("Looks right?", { timeout: 3 * 60 * 1000 });
  expect(authorized).toEqual([]);
  await page.getByRole("button", { name: "Find my matches" }).click();
  await expect(page).toHaveURL(/#jobs$/);
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter((key) => /needsProfile/.test(key)))).toEqual([]);
});

test("basics filled in before signing in are saved once back from Google, and their matches open", async ({ page }) => {
  const user = await createUser("basics");
  madeUsers.push(user.id);
  await page.goto("/#profile");
  await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
  await page.locator("#b-role").fill("Electrician");
  await page.locator("#b-role").press("Enter");
  await page.getByRole("button", { name: "Create my profile" }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Sign in to save your profile" })).toBeVisible();
  await signInAs(page, user.email);
  await expect(page).toHaveURL(/#jobs$/);
  await expect(page.getByRole("img", { name: /Match score \d+ out of 100/ }).first()).toBeVisible({ timeout: 2 * 60 * 1000 });
  const { access_token: token } = await sessionFor(user.email);
  const saved = await callApi<{ profile: { wanted_roles: string[] } }>("/profile", { token });
  expect(saved.profile.wanted_roles).toEqual(["Electrician"]);
});

test("logging in with a profile signs in and goes back to the page they were on", async ({ page }) => {
  const user = await createUser("login");
  madeUsers.push(user.id);
  await confirmProfile((await sessionFor(user.email)).access_token);
  await page.goto("/");
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Log in" }).click();
  await signInAs(page, user.email);

  await expect(page.getByRole("status").filter({ hasText: `Signed in as ${user.email}.` })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Your shortlist is ready" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Account menu/ })).toBeVisible();
});

const upload = (page: Page, file: { name: string; mimeType: string; buffer: Buffer }) =>
  page.locator('input[type="file"]').first().setInputFiles(file);

test("a Word resume is read while the user waits and opens for review; the same file again opens at once, without reading it again", async ({
  page,
}) => {
  await onAddProfile(page);
  const file = {
    name: "jack-obrien.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: docxOf(RESUME_TEXT.split("\n")),
  };
  const sent = page.waitForResponse((response) => response.url().endsWith("/api/resume") && response.request().method() === "POST");
  await upload(page, file);
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Reading your resume" })).toBeVisible();
  expect((await sent).status()).toBe(202);
  await expect(page.locator(".fbar")).toContainText("Looks right?", { timeout: 3 * 60 * 1000 });
  await expect(page.getByRole("heading", { level: 1, name: "Jack O'Brien" })).toBeVisible();

  await page.goto("/#profile");
  const again = page.waitForResponse((response) => response.url().endsWith("/api/resume") && response.request().method() === "POST");
  await upload(page, file);
  expect((await again).status()).toBe(202);
  await expect(page.locator(".fbar")).toContainText("Looks right?", { timeout: 10_000 });
});

test("an upload uses the session as it is when the file is chosen, not the one the page opened with", async ({ page }) => {
  const user = await createUser("upload");
  madeUsers.push(user.id);
  await storeSession(page, await sessionFor(user.email));
  await page.goto("/#profile");
  await expect(page.getByRole("button", { name: /Account menu/ })).toBeVisible();
  await page.waitForTimeout(1100); // a token is dated to the second, so the next one differs
  const renewed = await sessionFor(user.email);
  await page.evaluate((value) => {
    const key = Object.keys(localStorage).find((name) => /^sb-.+-auth-token$/.test(name))!;
    localStorage.setItem(key, value);
  }, JSON.stringify(renewed));
  const sent = page.waitForRequest((request) => request.url().endsWith("/api/resume") && request.method() === "POST");
  await upload(page, { name: "jack-obrien.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  expect((await sent).headers().authorization === `Bearer ${renewed.access_token}`).toBe(true);
});

test("a file that isn't a resume is read once, then the user is told it couldn't be read", async ({ page }) => {
  await onAddProfile(page);
  const writer = await page.context().newPage();
  await writer.setContent("<p>Shopping list: milk, eggs, bread.</p>");
  const pdf = await writer.pdf({ format: "A4" });
  await writer.close();
  await upload(page, { name: "shopping.pdf", mimeType: "application/pdf", buffer: pdf });
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Reading your resume" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "We couldn’t read that resume. Try another file." })).toBeVisible({
    timeout: 3 * 60 * 1000,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();
});

test("a sixth resume in a day is refused with the reason, and the page stays ready for another try", async ({ page }) => {
  await onAddProfile(page);
  // Locally the limit is lifted, so the API's answer at the limit stands in.
  await page.route("**/api/resume", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: "You've uploaded 5 resumes in the last 24 hours. Upload this one again tomorrow." }),
        })
      : route.fallback(),
  );
  await upload(page, {
    name: "jack-obrien.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: docxOf(RESUME_TEXT.split("\n")),
  });
  await expect(
    page.getByRole("status").filter({ hasText: "You've uploaded 5 resumes in the last 24 hours. Upload this one again tomorrow." }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Your dream job is one upload away" })).toBeVisible();
});

test("a signed-in user with no resume fills in the basics, and their matches are prepared", async ({ page }) => {
  const user = await createUser("basics");
  madeUsers.push(user.id);
  await storeSession(page, await sessionFor(user.email));
  await page.goto("/#profile");
  await page.getByRole("button", { name: "No resume handy? Fill in the basics" }).click();
  const role = page.locator("#b-role");
  await role.fill("Electrician");
  await role.press("Enter");
  await page.getByRole("button", { name: "Create my profile" }).click();
  await expect(page).toHaveURL(/#jobs$/);
  await expect(page.getByRole("img", { name: /Match score \d+ out of 100/ }).first()).toBeVisible({ timeout: 2 * 60 * 1000 });
  await expect(page.getByRole("heading", { level: 1, name: "Your shortlist is ready" })).toBeVisible();
});

test("the banner says the matches are being prepared on every tab, and that they're ready only once they are", async ({ page }) => {
  await matchedUser(page);
  let loading = true; // prepared already: the API's answer while they're being prepared stands in
  await page.route("**/api/jobs/loading", (route) => route.fulfill({ json: { loading } }));
  const listed: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/jobs\/(yours|applied|more)/.test(request.url())) listed.push(request.url());
  });
  await page.goto("/");
  const banner = page.locator(".scan");
  await expect(banner).toHaveAttribute("data-state", "busy");
  // Every state the banner has from here on.
  await page.evaluate(() => {
    const states = ((window as unknown as { states: string[] }).states = [] as string[]);
    const note = () => states.push(document.querySelector<HTMLElement>(".scan")?.dataset.state ?? "none");
    new MutationObserver(note).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-state"],
    });
  });
  const states = () => page.evaluate(() => [...new Set((window as unknown as { states: string[] }).states)]);
  for (const name of ["Applied", "More roles", "Yours"]) {
    const answered = page.waitForResponse((response) => /\/api\/jobs\/(yours|applied|more)/.test(response.url()));
    await page.getByRole("tab", { name }).click();
    await answered;
    await expect(banner).toHaveAttribute("data-state", "busy");
  }
  expect(await states()).toEqual(["busy"]);
  // The banner's asking doesn't load the lists again.
  const before = listed.length;
  await page.waitForResponse("**/api/jobs/loading");
  await page.waitForResponse("**/api/jobs/loading");
  expect(listed.length).toBe(before);
  loading = false;
  await expect(banner).toHaveAttribute("data-state", "done");
  expect(listed.length).toBe(before + 1);
  await expect(page.locator("article.job").first()).toBeVisible();
});

test("a laptop woken the next day with Jobs open shows Yours refilled, without a reload", async ({ page }) => {
  await page.clock.install();
  const token = await matchedUser(page);
  await page.goto("/");
  await expect(page.getByRole("tab", { name: /Yours/ })).toHaveAttribute("aria-selected", "true");
  const [best] = await everyId("/jobs/yours", token);
  const card = page.locator(`article.job[data-id="${best}"]`);
  await expect(card).toBeVisible();
  const { error } = await admin.from("job_matches").delete().eq("user_id", madeUsers.at(-1)!);
  if (error) throw error;
  const { error: staleError } = await admin.from("profiles").update({ scored_at: null }).eq("id", madeUsers.at(-1)!);
  if (staleError) throw staleError;
  const listed = page.waitForResponse((response) => response.url().includes("/api/jobs/yours"));
  await page.clock.fastForward("08:00:00");
  expect(((await (await listed).json()) as { matches: { jobId: string }[] }).matches[0]!.jobId).toBe(best);
  await expect(card).toBeVisible();
});

test("coming back to the page after a long time keeps the profile's unsaved edits", async ({ page }) => {
  await page.clock.install();
  await matchedUser(page);
  await page.goto("/#profile");
  await page.getByRole("button", { name: "Remove Leading Hand Electrician" }).click();
  const bar = page.getByRole("region", { name: "Actions" });
  await expect(bar).toContainText("You have unsaved changes");
  const loaded = page.waitForResponse((response) => response.url().endsWith("/api/profile"));
  await page.clock.fastForward("08:00:00");
  expect((await loaded).status()).toBe(200);
  await page.waitForTimeout(500);
  await expect(bar).toContainText("You have unsaved changes");
  await expect(page.getByRole("button", { name: "Remove Leading Hand Electrician" })).toHaveCount(0);
});

// When things go wrong.

test("a session that expired and can't be renewed opens as a visitor, ready to log in again", async ({ page }) => {
  const user = await createUser("expired");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await storeSession(page, { ...session, expires_at: Math.floor(Date.now() / 1000) - 3600, refresh_token: "revoked" });
  await page.goto("/");
  await expect(page.getByRole("status").filter({ hasText: "You’ve been signed out. Log in to see your matches." })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Your next role starts here" })).toBeVisible();
  await expect(page.locator("article.job").first()).toBeVisible();
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Log in" })).toBeVisible();
});

test("when the API fails or can't be reached the list says why, and Try again loads it", async ({ page }) => {
  const failing = (route: Route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "Something went wrong. Please try again." }),
    });
  await page.route("**/api/jobs/more*", failing);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "We couldn’t load these jobs" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText("Something went wrong. Please try again.");
  await page.unroute("**/api/jobs/more*", failing);
  await page.route("**/api/jobs/more*", (route) => route.abort("internetdisconnected"));
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("alert")).toHaveText("We couldn’t reach ApplyAhead. Check your connection and try again.");
  await page.unrouteAll();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator("article.job").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "We couldn’t load these jobs" })).toHaveCount(0);
});

test("a next page that fails keeps the jobs loaded, with Try again under them", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("article.job")).toHaveCount(30);
  await page.route(/\/api\/jobs\/more\?.*cursor=/, (route) => route.abort("internetdisconnected"));
  await page.locator("article.job").last().scrollIntoViewIfNeeded();
  const retry = page.locator(".list-end").getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await expect(page.locator("article.job")).toHaveCount(30);
  await page.unrouteAll();
  await retry.click();
  await expect(page.locator("article.job")).toHaveCount(60);
});

test("on a slow connection the list shows placeholders, and a search made meanwhile isn't replaced by the slower first page", async ({
  page,
}) => {
  await page.route("**/api/jobs/more*", async (route) => {
    if (!new URL(route.request().url()).searchParams.get("q")) await new Promise((resolve) => setTimeout(resolve, 3000));
    await route.fallback();
  });
  const firstPage = page.waitForResponse(
    (response) => response.url().includes("/api/jobs/more") && !new URL(response.url()).searchParams.get("q"),
  );
  await page.goto("/");
  await expect(page.getByRole("tabpanel")).toHaveAttribute("aria-busy", "true");
  const search = page.getByRole("searchbox", { name: /Search by role or company/ });
  await search.fill("electrician");
  await search.press("Enter");
  await expect(page.locator("article.job h3").first()).toContainText(/electrician/i);
  const searchCount = await tabCount(page, "more");
  await firstPage;
  await page.waitForTimeout(500); // time for the slower page to be (wrongly) shown
  await expect(page.locator("article.job h3").first()).toContainText(/electrician/i);
  expect(await tabCount(page, "more")).toBe(searchCount);
});

test("with no jobs at all the list says new ones land every night", async ({ page }) => {
  await page.route("**/api/jobs/more*", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ jobs: [], nextCursor: null, total: 0 }) }),
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Nothing here yet" })).toBeVisible();
  await expect(page.getByText("No open roles right now. New ones land every night.")).toBeVisible();
});

test("a job applied to in one tab is in Applied in another once it reloads", async ({ page }) => {
  await matchedUser(page);
  const other = await page.context().newPage();
  await page.goto("/");
  await other.goto("/");
  const card = page.locator("article.job").first();
  const jobId = (await card.getAttribute("data-id"))!;
  const saved = page.waitForResponse((response) => response.url().endsWith("/applied") && response.request().method() === "POST");
  const opened = page.context().waitForEvent("page");
  await card.getByRole("link", { name: /^Apply/ }).click();
  await (await opened).close();
  await page.bringToFront();
  await saved;
  await other.bringToFront();
  await other.reload();
  await expect(other.getByRole("tab", { name: /Yours/ })).toHaveAttribute("aria-selected", "true"); // Jobs opens on Yours once signed in
  await expect(other.locator("article.job").first()).toBeVisible();
  await expect(other.locator(`article.job[data-id="${jobId}"]`)).toHaveCount(0);
  await other.getByRole("tab", { name: /Applied/ }).click();
  await expect(other.locator(`article.job[data-id="${jobId}"]`)).toBeVisible();
});

test("an edited profile can be discarded, or saved to score Yours again, and How counts the new Yours", async ({ page }) => {
  const token = await matchedUser(page);
  await page.goto("/#profile");
  const roles = page.getByRole("button", { name: /^Remove / });
  await expect(roles).toHaveCount(PROFILE.wanted_roles.length + PROFILE.skills.length);
  await page.getByRole("button", { name: "Remove Leading Hand Electrician" }).click();
  const bar = page.getByRole("region", { name: "Actions" });
  await expect(bar).toContainText("You have unsaved changes");
  await bar.getByRole("button", { name: "Discard" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove Leading Hand Electrician" })).toBeVisible();

  await page.getByRole("button", { name: "Remove Leading Hand Electrician" }).click();
  await page.getByRole("button", { name: "Add a role" }).click();
  const role = page.locator("#p-role");
  await role.fill("Solar Installer");
  await role.press("Enter");
  await bar.getByRole("button", { name: "Save and rescore" }).click();
  await expect(page).toHaveURL(/#jobs$/);
  await expect(page.getByRole("tab", { name: /Yours/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("status").filter({ hasText: "Your shortlist is ready, best match first" })).toBeVisible({
    timeout: 2 * 60 * 1000,
  });
  const saved = await callApi<{ profile: { wanted_roles: string[] } }>("/profile", { token });
  expect(saved.profile.wanted_roles).toEqual(["Electrician", "Solar Installer"]);
  const yours = await tabCount(page, "yours");
  expect(yours).toBe((await everyId("/jobs/yours", token)).length);
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Why you’re ahead" }).click();
  await expect(page.locator(".stat").filter({ hasText: "shortlisted for you" }).locator("b")).toHaveText(yours.toLocaleString("en-AU"));
});
