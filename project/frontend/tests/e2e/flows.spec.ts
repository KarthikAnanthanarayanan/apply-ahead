import { expect, type Locator, type Page } from "@playwright/test";
import { callApi, confirmProfile, createUser, deleteUser, PROFILE, sessionFor, signInAs, storeSession, tabCount, test } from "./session";

const madeUsers: string[] = [];
test.afterEach(async () => {
  for (const id of madeUsers.splice(0)) await deleteUser(id);
});

async function newUser(page: Page): Promise<{ id: string; email: string; token: string }> {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await storeSession(page, session);
  return { ...user, token: session.access_token };
}

async function matchedUser(page: Page): Promise<{ id: string; email: string; token: string }> {
  const user = await newUser(page);
  await confirmProfile(user.token);
  return user;
}

const overflow = async (page: Page) => (await page.evaluate(() => document.documentElement.scrollWidth)) - page.viewportSize()!.width;
const card = (page: Page) => page.locator("article.job").first();
const tabOf = (page: Page, tab: "yours" | "more" | "applied") => page.locator(`.tabs [data-tab="${tab}"]`);
const heading = (page: Page | Locator, text: string | RegExp) => page.locator("h1, h2, h3", { hasText: text });
const section = (page: Page, title: string) =>
  page.locator(".pcard").filter({ has: page.locator("h2", { hasText: new RegExp(`^${title}$`) }) });
const menuItem = (page: Page, label: string) => page.locator("#pmenu .pmenu-item", { hasText: label });
const googleButton = (page: Page) => page.locator(".modal button", { hasText: "Continue with Google" });
const removeChip = (page: Page, chip: string) =>
  page
    .locator(".tag")
    .filter({ hasText: new RegExp(`^${chip}$`) })
    .locator("button");

test("a signed-in user never sees the visitor's page while their account loads, on any screen", async ({ page }) => {
  await matchedUser(page);
  await page.route(/\/api\/(profile|resume)$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.fallback();
  });
  await page.addInitScript(() => {
    const seen = ((window as unknown as { seen: string[] }).seen = [] as string[]);
    const wrong = [
      "Straight from Aus",
      "Less saturated",
      "There’s a shortlist with your name on it",
      "upload away",
      "See score",
      "Finish your profile",
    ];
    const note = () => {
      for (const text of wrong) if (document.body?.innerText.includes(text) && !seen.includes(text)) seen.push(text);
      if (document.querySelector("#cta") && !seen.includes("Profile button")) seen.push("Profile button");
      requestAnimationFrame(note);
    };
    note();
  });
  for (const [address, shown] of [
    ["/#jobs", page.locator(".tile .num").first()],
    ["/#profile", heading(page, "Contact")],
    ["/#how", page.locator(".stat", { hasText: "shortlisted for you" })],
  ] as const) {
    await page.goto("about:blank");
    await page.goto(address);
    await expect(shown).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
  }
});

test("the footer doesn't jump down the page as a screen loads", async ({ page }) => {
  await page.addInitScript(() => {
    const shifts = ((window as unknown as { shifts: number[] }).shifts = [] as number[]);
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) shifts.push((entry as unknown as { value: number }).value);
    }).observe({ type: "layout-shift", buffered: true });
  });
  for (const address of ["/#privacy", "/#how", "/#profile", "/#jobs"]) {
    await page.goto("about:blank");
    await page.goto(address);
    await expect(page.locator("#view h1")).toBeVisible();
    await page.waitForTimeout(1500);
    const largest = await page.evaluate(() => Math.max(0, ...(window as unknown as { shifts: number[] }).shifts));
    expect(largest, address).toBeLessThan(0.02);
  }
});

test("when a signed-in user's account can't be loaded, Jobs and the profile say so, and Try again loads it", async ({ page }) => {
  await matchedUser(page);
  await page.route("**/api/profile", (route) => route.abort("internetdisconnected"));
  for (const address of ["/#jobs", "/#profile"]) {
    await page.goto("about:blank");
    await page.goto(address);
    await expect(page.locator(".notice p")).toHaveText("We couldn’t reach ApplyAhead. Check your connection and try again.");
    await expect(page.locator("#avatar")).toBeVisible();
    await expect(page.getByText("Add your profile")).toHaveCount(0);
    await expect(page.getByText("Choose your resume")).toHaveCount(0);
  }
  await page.unrouteAll();
  await page.locator("button", { hasText: "Try again" }).click();
  await expect(heading(page, "Contact")).toBeVisible();
  await page.locator("#nav-jobs").click();
  await expect(card(page)).toBeVisible();
  await expect(tabOf(page, "yours")).toHaveAttribute("data-selected", "true");
});

const searchBox = (page: Page) => page.locator(".search input");

async function searchAndFilter(page: Page) {
  await expect(card(page)).toBeVisible();
  await searchBox(page).fill("electrician");
  await searchBox(page).press("Enter");
  await page.locator(".fbtn").click();
  const filtered = page.waitForResponse(/[?&]type=full_time/);
  await page.locator(".fgroup", { hasText: "Job type" }).locator(".fchip", { hasText: "Full-time" }).click();
  await page.locator(".fbtn").click();
  const answer = (await (await filtered).json()) as { total?: number; counts?: { yours: number } };
  const count = answer.counts?.yours ?? answer.total!;
  const shown = count >= 1000 ? `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(count);
  await expect(page.locator('.tabs [data-selected="true"]')).toContainText(shown);
}

async function expectSearchAndFilter(page: Page) {
  await expect(searchBox(page)).toHaveValue("electrician");
  await expect(page.locator(".fbtn-n")).toHaveText("1");
}

async function expectNoSearchOrFilter(page: Page) {
  await expect(card(page)).toBeVisible();
  await expect(searchBox(page)).toHaveValue("");
  await expect(page.locator(".fbtn")).toHaveAttribute("data-on", "false");
}

test("a refresh puts a visitor back on More roles with no search or filters", async ({ page }) => {
  await page.goto("/");
  await searchAndFilter(page);
  await tabOf(page, "applied").click();
  await page.reload();
  await expect(tabOf(page, "more")).toHaveAttribute("data-selected", "true");
  await expectNoSearchOrFilter(page);
});

test("a refresh puts a signed-in user back on Yours with no search or filters", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await searchAndFilter(page);
  await tabOf(page, "more").click();
  await page.reload();
  await expect(tabOf(page, "yours")).toHaveAttribute("data-selected", "true");
  await expectNoSearchOrFilter(page);
});

test("the search and filters are still there back from Google, whether sign-in was cancelled or worked", async ({ page }) => {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  await confirmProfile((await sessionFor(user.email)).access_token);
  await page.goto("/");
  await searchAndFilter(page);
  await logInTo(page, "error=access_denied&error_description=The+user+denied+access");
  await expect(page.locator(".modal .err")).toHaveText(/cancel/i);
  await expectSearchAndFilter(page);
  await page.unrouteAll();
  await signInAs(page, user.email);
  await expect(page.locator("#avatar")).toBeVisible();
  await expect(tabOf(page, "yours")).toHaveAttribute("data-selected", "true");
  await expectSearchAndFilter(page);
  await page.reload();
  await expectNoSearchOrFilter(page);
});

const cards = (page: Page) => page.locator("article.job");
const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

async function loadSecondPage(page: Page) {
  await expect(cards(page)).toHaveCount(30);
  await cards(page).last().scrollIntoViewIfNeeded();
  await expect.poll(() => cards(page).count()).toBeGreaterThan(30);
  await page.waitForTimeout(500);
}

async function slowLists(page: Page, ms: number) {
  await page.route(/\/api\/jobs\/(yours|more|applied)\?/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.fallback();
  });
}

test("switching back to a tab shows its loaded jobs at once, at the same scroll position", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await loadSecondPage(page);
  const loaded = await cards(page).count();
  await tabOf(page, "more").focus();
  await page.evaluate(() => window.scrollTo(0, 1500));
  const was = await scrollY(page);
  await slowLists(page, 3000);
  await page.evaluate(() => document.querySelector<HTMLElement>('[data-tab="more"]')!.click());
  await expect(page.locator(".list .skel").first()).toBeVisible();
  await page.evaluate(() => document.querySelector<HTMLElement>('[data-tab="yours"]')!.click());
  expect(await cards(page).count()).toBe(loaded);
  expect(await scrollY(page)).toBe(was);
  await page.waitForTimeout(3600);
  expect(await cards(page).count()).toBe(loaded);
  expect(await scrollY(page)).toBe(was);
});

test("going to another page and Back shows the jobs where they were left", async ({ page }) => {
  await page.goto("/");
  await loadSecondPage(page);
  const loaded = await cards(page).count();
  const was = await scrollY(page);
  expect(was).toBeGreaterThan(1000);
  await page.evaluate(() => document.querySelector<HTMLElement>("#nav-how")!.click());
  await expect(heading(page, "Shortlisted for you")).toBeVisible();
  expect(await scrollY(page)).toBe(0);
  await page.locator("#cta").click();
  await expect(page.locator("#pmenu")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#pmenu")).toHaveCount(0);
  await expect(cards(page)).toHaveCount(loaded);
  await expect.poll(() => scrollY(page)).toBe(was);
});

test("coming back after a long time refreshes the list in place: no jump, nothing closed, no loading screen", async ({ page }) => {
  await page.clock.install();
  await matchedUser(page);
  await page.goto("/");
  await searchAndFilter(page);
  await page.locator(".fbtn").click();
  await page.locator(".ffoot button", { hasText: "Clear filters" }).click();
  await searchBox(page).fill("");
  await loadSecondPage(page);
  const loaded = await cards(page).count();
  await card(page)
    .locator("button.tailor")
    .evaluate((button: HTMLElement) => button.click());
  const modal = tailorModal(page);
  await expect(modal).toBeVisible();
  const was = await scrollY(page);
  await page.evaluate(() => {
    const low = ((window as unknown as { low: number }).low = document.querySelectorAll("article.job").length);
    const note = () => {
      const now = document.querySelectorAll("article.job").length;
      if (now < (window as unknown as { low: number }).low) (window as unknown as { low: number }).low = now;
    };
    new MutationObserver(note).observe(document.body, {
      subtree: true,
      childList: true,
    });
    return low;
  });
  const listed = page.waitForResponse((response) => /\/api\/jobs\/yours\?.*cursor=/.test(response.url()));
  await page.clock.fastForward("08:00:00");
  await listed;
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => (window as unknown as { low: number }).low)).toBe(loaded);
  expect(await cards(page).count()).toBe(loaded);
  expect(await scrollY(page)).toBe(was);
  await expect(modal).toBeVisible();
  await expect(page.locator("#avatar")).toBeVisible();
});

test("a tab clicked while the account loads stays the one shown", async ({ page }) => {
  await matchedUser(page);
  await page.route(/\/api\/(profile|resume)$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fallback();
  });
  await page.goto("/");
  await tabOf(page, "applied").click();
  await expect(heading(page, "Your first yes starts here")).toBeVisible();
  await expect(tabOf(page, "applied")).toHaveAttribute("data-selected", "true");
  await page.reload();
  await tabOf(page, "more").click();
  await expect(card(page)).toBeVisible();
  await expect(page.locator("#avatar")).toBeVisible();
  await expect(tabOf(page, "more")).toHaveAttribute("data-selected", "true");
});

test("clicking quickly between tabs shows only the last one's jobs, with counts that match", async ({ page }) => {
  const { token } = await matchedUser(page);
  const yours = await callApi<{
    matches: { jobId: string }[];
    counts: { yours: number };
  }>("/jobs/yours", { token });
  for (const { jobId } of yours.matches.slice(0, 2)) await callApi(`/jobs/${jobId}/applied`, { token, method: "POST" });
  let at = 0;
  await page.route(/\/api\/jobs\/(yours|more|applied)\?/, async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, [1500, 100, 900, 50, 1200][at++ % 5]));
    await route.fulfill({ response });
  });
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  for (const tab of ["more", "applied", "yours", "more", "yours", "applied"] as const) await tabOf(page, tab).click();
  await expect(cards(page)).toHaveCount(2);
  await page.waitForTimeout(3000);
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).first()).toContainText("Open again");
  expect(await tabCount(page, "applied")).toBe(2);
});

test("a list on its way when a job is applied to doesn't bring the job back, or count it twice", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await searchAndFilter(page);
  const before = await tabCount(page, "yours");
  await tabOf(page, "applied").click();
  await expect(heading(page, /Nothing matches/)).toBeVisible();
  await page.route(/\/api\/jobs\/yours\?/, async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fulfill({ response });
  });
  const asked = page.waitForRequest(/\/api\/jobs\/yours\?/);
  await tabOf(page, "yours").click();
  await asked;
  const jobId = (await card(page).getAttribute("data-id"))!;
  const opened = page.context().waitForEvent("page");
  await card(page).locator("a.apply").click();
  await (await opened).close();
  await page.bringToFront();
  await expect(page.locator(`article.job[data-id="${jobId}"]`)).toHaveCount(0);
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(400);
    await expect(page.locator(`article.job[data-id="${jobId}"]`)).toHaveCount(0, { timeout: 1 });
  }
  expect(await tabCount(page, "yours")).toBe(before - 1);
  expect(await tabCount(page, "applied")).toBe(1);
});

test("a job applied to while the list waits on another job's save doesn't come back", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  const releases: (() => void)[] = [];
  await page.route(/\/api\/jobs\/[^/]+\/applied$/, async (route) => {
    await new Promise<void>((resolve) => releases.push(resolve));
    await route.continue();
  });
  const applyToFirst = async () => {
    const jobId = (await card(page).getAttribute("data-id"))!;
    const opened = page.context().waitForEvent("page");
    await card(page).locator("a.apply").click();
    await (await opened).close();
    await page.bringToFront();
    const applied = page.locator(`article.job[data-id="${jobId}"]`);
    await expect(applied).toHaveCount(0);
    return applied;
  };
  await applyToFirst();
  await tabOf(page, "more").click();
  await tabOf(page, "yours").click();
  await page.waitForTimeout(600);
  const second = await applyToFirst();
  releases[0]!();
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(400);
    await expect(second).toHaveCount(0, { timeout: 1 });
  }
  releases[1]!();
  await expect.poll(() => tabCount(page, "applied")).toBe(2);
});

async function pdfOf(page: Page, text: string): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const writer = await page.context().newPage();
  await writer.setContent("<pre></pre>");
  await writer.locator("pre").evaluate((el, value) => (el.textContent = value), text);
  const buffer = await writer.pdf({ format: "A4" });
  await writer.close();
  return { name: "resume.pdf", mimeType: "application/pdf", buffer };
}

const RESUME = `Jack O'Brien
A-Grade Electrician, Ipswich QLD, jack.obrien.sparky@example.com

EXPERIENCE
Electrician / Leading Hand, Stowe Australia, Brisbane (2021 - present)
- Lead a crew of 4 on commercial fit-outs up to $3M, including the Springfield Central office tower
- Install and test switchboards, LV distribution and emergency lighting to AS/NZS 3000
Electrician, Ipswich Electrical Services (2018 - 2021)
- Domestic and light commercial installs, solar PV connections and fault finding

QUALIFICATIONS
Certificate III in Electrotechnology Electrician, TAFE Queensland, 2018

SKILLS
Switchboard installation, cable termination, PLC basics, fault finding, reading drawings, solar PV, data cabling`;
const chooseFile = (page: Page) => page.locator('input[type="file"]').first();
const actions = (page: Page) => page.locator(".fbar");
const keptOnDevice = (page: Page) => page.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }));

test("a refresh keeps the basics a visitor has typed", async ({ page }) => {
  await page.goto("/#profile");
  await page.locator("button", { hasText: "No resume handy" }).click();
  await page.locator("#b-role").fill("Electrician");
  await page.locator("#b-role").press("Enter");
  await page.locator("#b-inst").fill("TAFE Queensland");
  await page.reload();
  await expect(removeChip(page, "Electrician")).toBeVisible();
  await expect(page.locator("#b-inst")).toHaveValue("TAFE Queensland");
});

test("a refresh keeps unsaved profile edits, Discard drops them, and signing out leaves none on the device", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/#profile");
  await removeChip(page, "Leading Hand Electrician").click();
  await page.locator("#c-phone").fill("0400 555 303");
  await page.reload();
  await expect(actions(page)).toContainText("You have unsaved changes");
  await expect(page.locator("#c-phone")).toHaveValue("0400 555 303");
  await expect(removeChip(page, "Leading Hand Electrician")).toHaveCount(0);
  await actions(page).locator("button", { hasText: "Discard" }).click();
  await page.reload();
  await expect(removeChip(page, "Leading Hand Electrician")).toBeVisible();
  await expect(actions(page)).toHaveCount(0);

  await page.locator("#c-phone").fill("0400 555 303");
  await page.locator("#avatar").click();
  await menuItem(page, "Sign out").click();
  await expect(toastSaying(page, "Signed out.")).toBeVisible();
  const kept = await keptOnDevice(page);
  for (const secret of ["0400 555 303", "Stowe", "access_token", "Jack"]) expect(kept.includes(secret), secret).toBe(false);
});

test("refreshing while a resume is being read carries on reading it, and a refresh keeps edits made in its review", async ({ page }) => {
  await newUser(page);
  await page.goto("/#profile");
  const file = await pdfOf(page, `${RESUME} ${Date.now()}`);
  const sent = page.waitForResponse((response) => response.url().endsWith("/api/resume") && response.request().method() === "POST");
  await chooseFile(page).setInputFiles(file);
  await sent;
  await page.reload();
  await expect(page.locator(".modal h2", { hasText: "Reading your resume" })).toBeVisible();
  await expect(actions(page)).toContainText("Looks right?", { timeout: 60_000 });
  await page.locator("#c-location").fill("Ipswich QLD");
  await page.reload();
  await expect(actions(page)).toContainText("Looks right?");
  await expect(page.locator("#c-location")).toHaveValue("Ipswich QLD");
  await page.reload();
  await expect(page.locator("#c-location")).toHaveValue("Ipswich QLD");
  await expect(page.locator(".modal")).toHaveCount(0);
});

test("refreshing before a resume has been sent leaves Create profile ready to choose it again", async ({ page }) => {
  await newUser(page);
  await page.goto("/#profile");
  const file = await pdfOf(page, RESUME);
  await page.route("**/api/resume", (route) => (route.request().method() === "POST" ? undefined : route.fallback()));
  await chooseFile(page).setInputFiles(file);
  await expect(page.locator(".modal h2", { hasText: "Reading your resume" })).toBeVisible();
  await page.reload();
  await expect(chooseFile(page)).toBeAttached();
  await page.waitForTimeout(500);
  await expect(page.locator(".modal")).toHaveCount(0);
});

test("replacing a resume keeps the user's matches on Jobs, and its review survives a refresh", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/#profile");
  await chooseFile(page).setInputFiles(await pdfOf(page, `${RESUME} ${Date.now()}`));
  await expect(actions(page)).toContainText("Looks right?", { timeout: 60_000 });
  await page.locator("#nav-jobs").click();
  await expect(page.locator(".tile .num").first()).toBeVisible();
  await expect(tabOf(page, "yours")).toHaveAttribute("data-selected", "true");
  await page.goBack();
  await expect(actions(page)).toContainText("Looks right?");
  await page.reload();
  await expect(actions(page)).toContainText("Looks right?");
});

test("a project's title and description can be typed with spaces, and are saved as typed", async ({ page }) => {
  const { token } = await matchedUser(page);
  await page.goto("/#profile");
  await section(page, "Projects").locator(".addlink").click();
  await page.locator("#p0").pressSequentially("Home solar monitor");
  await page.locator("#p0d").pressSequentially("Logs power use: every minute.");
  await expect(page.locator("#p0")).toHaveValue("Home solar monitor");
  await page.locator("button", { hasText: "Done" }).click();
  await expect(section(page, "Projects").locator(".rowbtn").first()).toHaveText("Home solar monitor · Logs power use: every minute.");
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await expect(page).toHaveURL(/#jobs$/);
  const { profile } = await callApi<{ profile: { projects: { name: string; description: string }[] } }>("/profile", { token });
  expect(profile.projects[0]).toMatchObject({
    name: "Home solar monitor",
    description: "Logs power use: every minute.",
  });
});

test("adding a role or skill past the limit says so and keeps what was typed", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/#profile");
  await section(page, "Roles").locator(".addlink").click();
  for (const role of ["Solar Installer", "Lift Mechanic", "Cable Jointer"]) {
    await page.locator("#p-role").fill(role);
    await page.locator("#p-role").press("Enter");
  }
  await expect(removeChip(page, "Cable Jointer")).toBeVisible();
  const input = page.locator("#p-role");
  await input.fill("Rigger");
  await input.press("Enter");
  await expect(page.locator(".err")).toHaveText("You can have up to 5 roles. Remove one to add another.");
  await expect(input).toHaveValue("Rigger");
  await removeChip(page, "Lift Mechanic").click();
  await expect(page.locator(".err")).toHaveCount(0);
});

test("saving with no roles left says to add one, and nothing is sent", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/#profile");
  const sent: string[] = [];
  page.on("request", (request) => request.url().endsWith("/profile/confirm") && sent.push(request.url()));
  for (const role of ["Leading Hand Electrician", "Electrician"]) await removeChip(page, role).click();
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await expect(toastSaying(page, "Add at least one role first")).toBeVisible();
  await expect(actions(page)).toBeVisible();
  expect(sent).toEqual([]);
});

test("double clicking Save sends the profile once, and a failed save keeps the edits to try again", async ({ page }) => {
  const { token } = await matchedUser(page);
  await page.goto("/#profile");
  await page.locator("#c-phone").fill("0400 555 303");
  let sent = 0;
  let failing = true;
  await page.route("**/api/profile/confirm", async (route) => {
    sent++;
    await new Promise((resolve) => setTimeout(resolve, 600));
    await (failing ? route.abort("internetdisconnected") : route.fallback());
  });
  const save = actions(page).locator(".choose");
  await save.dblclick();
  await expect(save).toHaveClass(/is-busy/);
  await expect(toastSaying(page, "We couldn’t reach ApplyAhead. Check your connection and try again.")).toBeVisible();
  expect(sent).toBe(1);
  await expect(page.locator("#c-phone")).toHaveValue("0400 555 303");
  failing = false;
  await save.click();
  await expect(page).toHaveURL(/#jobs$/);
  await expect(toastSaying(page, "We couldn’t reach ApplyAhead.")).toHaveCount(0, { timeout: 1_000 }); // the old error is gone
  expect(sent).toBe(2);
  const { profile } = await callApi<{ profile: { contact: { phone: string } } }>("/profile", { token });
  expect(profile.contact.phone).toBe("0400 555 303");
});

test("very long and empty fields are refused with a reason or saved, and never break the page", async ({ page }) => {
  await matchedUser(page);
  const wide = () => overflow(page);
  await page.goto("/#profile");
  await page.locator("#c-name").fill("N".repeat(70_000));
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await expect(toastSaying(page, "The request body is too large.")).toBeVisible();
  await expect(actions(page)).toContainText("You have unsaved changes");
  await page.locator("#c-name").fill("N".repeat(300));
  await section(page, "Roles").locator(".addlink").click();
  await page.locator("#p-role").fill("R".repeat(100));
  await page.locator("#p-role").press("Enter");
  expect(await wide()).toBeLessThanOrEqual(0);
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await expect(page).toHaveURL(/#jobs$/);
  await page.goto("/#profile");
  await expect(page.locator("#c-name")).toHaveValue("N".repeat(300));
  await expect(page.locator(".tag").filter({ hasText: "RRR" })).toBeInViewport();
  const tag = (await page.locator(".tag").filter({ hasText: "RRR" }).boundingBox())!;
  expect(tag.x + tag.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(await wide()).toBeLessThanOrEqual(0);
  await page.locator("#c-name").fill("");
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await expect(page).toHaveURL(/#jobs$/);
});

async function signedInOnce(page: Page): Promise<void> {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await confirmProfile(session.access_token);
  await page.goto("/#privacy");
  await storeSession(page, session, true);
  await page.goto("about:blank");
  await page.goto("/");
  await expect(page.locator(".tile .num").first()).toBeVisible();
}

test("signing out while the sign-in service can't be reached still signs out this device", async ({ page }) => {
  await signedInOnce(page);
  await page.route("**/auth/v1/logout**", (route) => route.abort("internetdisconnected"));
  await page.locator("#avatar").click();
  await menuItem(page, "Sign out").click();
  await expect(toastSaying(page, "Signed out.")).toBeVisible();
  expect((await keptOnDevice(page)).includes("access_token")).toBe(false);
  await page.reload();
  await expect(page.locator(".welcome")).toContainText("Less saturated");
  await expect(page.locator("#cta")).toBeVisible();
});

test("a session that ends while the page is open says so, and Log in is there", async ({ page }) => {
  await signedInOnce(page);
  const other = await page.context().newPage();
  await other.goto("/#how");
  await other.locator("#avatar").click();
  await menuItem(other, "Sign out").click();
  await expect(toastSaying(other, "Signed out.")).toBeVisible();
  await page.bringToFront();
  await expect(toastSaying(page, "You’ve been signed out. Log in to see your matches.")).toBeVisible();
  await page.locator("#cta").click();
  await expect(menuItem(page, "Log in")).toBeVisible();
});

test("a session the API no longer accepts signs out and says so", async ({ page }) => {
  await signedInOnce(page);
  await page.route(/\/api\/(profile|resume)$/, (route) => route.fulfill({ status: 401, json: { error: "Sign in to continue." } }));
  await page.reload();
  await expect(toastSaying(page, "You’ve been signed out. Log in to see your matches.")).toBeVisible();
  await expect(card(page)).toBeVisible();
  await expect(page.locator("#cta")).toBeVisible();
});

const jobLike = (changes: object) => ({
  jobId: "00000000-0000-4000-8000-000000000001",
  title: "Electrician",
  company: "Acme",
  location: "Perth WA",
  employmentType: "full_time",
  workMode: null,
  pay: null,
  postedAt: new Date().toISOString(),
  applyUrl: "https://jobs.example.com/1",
  ...changes,
});

const feedOf = (jobs: object[]) => ({ jobs, nextCursor: null, total: jobs.length });

test("a job's link opens only on http or https, and its text is never read as HTML", async ({ page }) => {
  const bad = [
    "javascript:window.hacked=1",
    "JaVaScRiPt:window.hacked=1",
    " javascript:window.hacked=1",
    "data:text/html,<script>1</script>",
    "vbscript:1",
    "file:///etc/passwd",
    "//evil.example.com",
    "not a link",
    "",
  ];
  const html = `<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>`;
  const jobs = [
    ...bad.map((applyUrl, at) => jobLike({ jobId: `00000000-0000-4000-8000-0000000001${at + 10}`, title: `Bad ${at}`, applyUrl })),
    jobLike({ title: html, company: html, location: html, pay: html }),
  ];
  await page.route("**/api/jobs/more*", (route) => route.fulfill({ json: feedOf(jobs) }));
  await page.goto("/");
  await expect(cards(page)).toHaveCount(jobs.length);
  for (const at of bad.keys()) await expect(cards(page).nth(at).locator("a")).toHaveCount(0);
  const last = cards(page).last();
  await expect(last.locator("h3")).toHaveText(html);
  await expect(last.locator("img, script")).toHaveCount(0);
  const opened = page.context().waitForEvent("page");
  await last.locator("a.apply").click();
  const jobPage = await opened;
  expect(jobPage.url()).toBe("https://jobs.example.com/1");
  expect(await jobPage.evaluate(() => window.opener)).toBeNull();
  await jobPage.close();
  await page.bringToFront();
  await expect.poll(() => tabCount(page, "applied")).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { hacked?: number }).hacked)).toBeUndefined();
});

test("a job with no company, location, pay, type or link still shows its title, and nothing empty", async ({ page }) => {
  const bare = jobLike({ company: null, location: null, employmentType: null, applyUrl: null });
  const long = jobLike({
    jobId: "00000000-0000-4000-8000-000000000002",
    title: "Senior".padEnd(188, "x"),
    company: "Company".padEnd(83, "y"),
    location: "Z".repeat(120),
  });
  await page.route("**/api/jobs/more*", (route) => route.fulfill({ json: feedOf([bare, long]) }));
  await page.goto("/");
  await expect(cards(page)).toHaveCount(2);
  const first = cards(page).first();
  await expect(first.locator("h3")).toHaveText("Electrician");
  await expect(first.locator("a")).toHaveCount(0);
  await expect(first.locator(".co")).toHaveCount(0);
  await expect(first).not.toContainText(/null|undefined|NaN/);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});

test("a file that can't be a resume is refused at once with the reason, and nothing is sent", async ({ page }) => {
  await newUser(page);
  await page.goto("/#profile");
  const sent: string[] = [];
  page.on("request", (request) => request.method() === "POST" && request.url().endsWith("/api/resume") && sent.push(request.url()));
  for (const [name, buffer, reason] of [
    ["photo.png", Buffer.from("png"), "That file isn’t a PDF or Word document."],
    ["resume.doc", Buffer.from("doc"), "That’s an older Word file. Save it as .docx or PDF and choose it again."],
    ["resume.pdf", Buffer.alloc(0), "That file is empty. Choose another."],
    ["resume.pdf", Buffer.alloc(10 * 1024 * 1024 + 1, 32), "That file is over 10 MB. Try a smaller PDF."],
  ] as const) {
    await chooseFile(page).setInputFiles({ name, mimeType: "application/octet-stream", buffer });
    await expect(toastSaying(page, reason)).toBeVisible();
    await expect(page.locator(".modal")).toHaveCount(0);
  }
  expect(sent).toEqual([]);
});

test("a PDF that can't be read, and choosing a second file while one is read, leave the page ready for another try", async ({ page }) => {
  await newUser(page);
  await page.goto("/#profile");
  let sent = 0;
  page.on("request", (request) => request.method() === "POST" && request.url().endsWith("/api/resume") && sent++);
  const broken = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nnot really a pdf") };
  await chooseFile(page).setInputFiles(broken);
  await expect(page.locator(".modal")).toBeVisible();
  await chooseFile(page).setInputFiles(broken);
  await expect(toastSaying(page, "We couldn’t read that resume. Try another file.")).toBeVisible({
    timeout: 60_000,
  });
  expect(sent).toBe(1);
  await expect(page.locator(".modal")).toHaveCount(0);
  await chooseFile(page).setInputFiles(await pdfOf(page, `${RESUME} ${Date.now()}`));
  await expect(actions(page)).toContainText("Looks right?", { timeout: 60_000 });
});

async function logInTo(page: Page, answer: string) {
  await page.route("**/auth/v1/authorize**", (route) => {
    const back = new URL(new URL(route.request().url()).searchParams.get("redirect_to")!);
    return route.fulfill({ status: 302, headers: { location: `${back.origin}${back.pathname}?${answer}${back.hash}` } });
  });
  await page.locator("#cta").click();
  await menuItem(page, "Log in").click();
}

test("cancelling at Google, or a sign-in that fails, opens Log in again with the reason and a clean address", async ({ page }) => {
  for (const [answer, reason] of [
    ["error=access_denied&error_description=The+user+denied+access", /cancel/i],
    ["error=server_error&error_description=Unable+to+exchange+external+code", /sign-in|sign you in|didn’t/i],
  ] as const) {
    await page.goto("/");
    await logInTo(page, answer);
    const modal = page.locator(".modal");
    await expect(modal.locator(".err")).toHaveText(reason);
    await expect(googleButton(page)).not.toHaveAttribute("data-busy");
    expect(page.url()).not.toMatch(/error|code=/);
    await page.unrouteAll();
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    await expect(card(page)).toBeVisible();
    await page.reload();
    await expect(card(page)).toBeVisible();
    await expect(modal).toHaveCount(0);
  }
});

test("Back from Google's page leaves the Log in button working", async ({ page }) => {
  await page.route("**/auth/v1/authorize**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Google</title>" }));
  await page.goto("/");
  await page.locator("#cta").click();
  await menuItem(page, "Log in").click();
  await expect(page).toHaveTitle("Google");
  await page.goBack();
  await expect(page.locator(".modal")).toHaveCount(0);
  await page.locator("#cta").click();
  await menuItem(page, "Log in").click();
  await expect(page).toHaveTitle("Google");
});

const failing = (status: number, error: string) => ({ status, contentType: "application/json", body: JSON.stringify({ error }) });
const toastSaying = (page: Page, text: string | RegExp) => page.locator(".toast", { hasText: text });
const tailorModal = (page: Page) => page.locator('.modal[data-kind="tailor"]');

test("when Tailor can't be loaded, saved or undone, it says why, the job goes back as it was and can be tried again", async ({ page }) => {
  await matchedUser(page);
  await page.route(/\/api\/tailor\//, (route) => route.fulfill(failing(500, "Something went wrong. Please try again.")));
  await page.goto("/");
  await card(page).locator("button.tailor").click();
  const modal = tailorModal(page);
  await expect(modal.locator(".tl-sent p")).toHaveText("Something went wrong. Please try again.");
  await page.unrouteAll();
  await page.route(/\/api\/tailor\/[^/]+\/(claude|chatgpt)$/, (route) =>
    route.fulfill(failing(429, "Too many tailor requests. Try again later.")),
  );
  await modal.locator("button", { hasText: "Try again" }).click();
  let opened = page.context().waitForEvent("page");
  await modal.locator(".tl-ai a", { hasText: "Claude" }).click();
  await (await opened).close();
  await page.bringToFront();
  await expect(toastSaying(page, "Too many tailor requests. Try again later.")).toBeVisible();
  await page.waitForTimeout(700);
  await expect(modal.locator(".tl-ai a", { hasText: "Claude" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card(page).locator("button.tailor")).toBeVisible();

  await page.unrouteAll();
  await card(page).locator("button.tailor").click();
  opened = page.context().waitForEvent("page");
  const saved = page.waitForResponse((response) => response.request().method() === "POST" && /\/tailor\//.test(response.url()));
  await modal.locator(".tl-ai a", { hasText: "ChatGPT" }).click();
  await (await opened).close();
  await page.bringToFront();
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(card(page).locator("button.tailor.done")).toBeVisible();
  expect((await saved).ok()).toBe(true);
  await page.route(/\/api\/tailor\//, (route) => route.fulfill(failing(500, "Something went wrong. Please try again.")));
  await card(page).locator("button", { hasText: "Undo tailor" }).click();
  await expect(toastSaying(page, "Something went wrong. Please try again.")).toBeVisible();
  await expect(card(page).locator("button.tailor.done")).toBeVisible();
});

test("Apply and Tailor change only their own card, keep the scroll position and don't move the page behind a modal", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await tabOf(page, "more").click();
  await expect.poll(() => cards(page).count()).toBeGreaterThan(15);
  await cards(page).nth(8).scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  const jobId = (await cards(page).nth(8).getAttribute("data-id"))!;
  const target = page.locator(`article.job[data-id="${jobId}"]`);
  await page.evaluate((id) => {
    const changed = ((window as unknown as { changed: Set<string> }).changed = new Set<string>());
    for (const el of document.querySelectorAll<HTMLElement>("article.job")) {
      if (el.dataset.id === id) continue;
      new MutationObserver(() => changed.add(el.dataset.id!)).observe(el, { subtree: true, childList: true, characterData: true });
    }
  }, jobId);
  const place = () =>
    target.evaluate((el) => [window.scrollY, Math.round(el.getBoundingClientRect().left), Math.round(el.getBoundingClientRect().top)]);
  const before = await place();
  await target.locator("button.tailor").click();
  await expect(tailorModal(page)).toBeVisible();
  await page.waitForTimeout(300);
  expect(await place()).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(tailorModal(page)).toHaveCount(0);
  expect(await place()).toEqual(before);

  const sent: string[] = [];
  page.on("request", (request) => request.method() === "POST" && request.url().endsWith("/applied") && sent.push(request.url()));
  const tabs: Page[] = [];
  page.context().on("page", (opened) => tabs.push(opened));
  const applied = await tabCount(page, "applied");
  await target.locator("a.apply").dblclick();
  await expect.poll(() => tabs.length).toBeGreaterThan(0);
  await page.bringToFront();
  await expect(target).toHaveCount(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(before[0]);
  expect(await page.evaluate(() => [...(window as unknown as { changed: Set<string> }).changed])).toEqual([]);
  expect(sent).toHaveLength(1);
  expect(await tabCount(page, "applied")).toBe(applied + 1);
  for (const opened of tabs) await opened.close();
});

test("a Move back that fails puts the job back in Applied and says why; too many requests says so too", async ({ page }) => {
  const { token } = await matchedUser(page);
  await page.goto("/");
  const jobId = (await card(page).getAttribute("data-id"))!;
  await callApi(`/jobs/${jobId}/applied`, { token, method: "POST" });
  await page.reload();
  await tabOf(page, "applied").click();
  await page.route("**/api/jobs/*/applied", (route) => route.fulfill(failing(429, "Too many apply requests. Try again later.")));
  await page.locator(`article.job[data-id="${jobId}"]`).locator("button", { hasText: "Move back" }).dblclick();
  await expect(toastSaying(page, "Too many apply requests. Try again later.")).toBeVisible();
  await expect(page.locator(`article.job[data-id="${jobId}"]`)).toBeVisible();
  expect(await tabCount(page, "applied")).toBe(1);
});

test("when there are too many requests the list says so, and Try again loads it", async ({ page }) => {
  await page.route("**/api/jobs/more*", (route) => route.fulfill(failing(429, "Too many requests. Try again later.")));
  await page.goto("/");
  await expect(page.getByText(/Too many .*requests/)).toBeVisible();
  await page.unrouteAll();
  await page.locator("button", { hasText: "Try again" }).click();
  await expect(card(page)).toBeVisible();
});

test("everything on Jobs works from the keyboard, focus is always visible, and Escape closes a modal", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const style = getComputedStyle(el);
      const search = el.tagName === "INPUT" && el.closest(".search");
      const ringed = search
        ? getComputedStyle(search, "::after").opacity !== "0"
        : style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
      return {
        name: (el.innerText || el.id).replace(/\s+/g, " ").trim(),
        tag: el.tagName,
        ringed,
      };
    });
  const reached: string[] = [];
  for (let i = 0; i < 24; i++) {
    await page.keyboard.press("Tab");
    const at = await focused();
    if (at.tag === "BODY") break;
    reached.push(at.name);
    await expect.poll(async () => (await focused()).ringed, `${at.tag} ${at.name}`).toBe(true);
  }
  for (const wanted of [/ApplyAhead|^home$/, /Yours/, /^Tailor/, /^Apply/])
    expect(
      reached.some((name) => wanted.test(name)),
      `${wanted} in ${reached.join(" | ")}`,
    ).toBe(true);

  await tabOf(page, "yours").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabOf(page, "more")).toHaveAttribute("data-selected", "true");
  await expect(card(page)).toBeVisible();
  for (const key of ["End", "Home", "ArrowDown", "Alt+ArrowRight"]) await page.keyboard.press(key);
  await expect(tabOf(page, "more")).toHaveAttribute("data-selected", "true");
  const tailor = card(page).locator("button.tailor");
  await tailor.focus();
  await page.keyboard.press("Enter");
  await expect(tailorModal(page).locator(".tl-ai a", { hasText: "Claude" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tailorModal(page)).toHaveCount(0);
  await expect(tailor).toBeFocused();
});

test("a resume still opens for review when checks on it drop out or the session is renewed meanwhile", async ({ page }) => {
  await newUser(page);
  await page.goto("/#profile");
  await expect(chooseFile(page)).toBeAttached();
  let checks = 0;
  await page.route(/\/api\/resume$/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    checks++;
    return checks <= 3 ? route.abort() : route.fallback();
  });
  await chooseFile(page).setInputFiles(await pdfOf(page, `${RESUME} ${Date.now()}`));
  await expect(actions(page)).toContainText("Looks right?", { timeout: 60_000 });
  expect(checks).toBeGreaterThan(3);
});

test("an upload that can't be sent, or whose reading can't be followed, says so and leaves the page ready", async ({ page }) => {
  await newUser(page);
  await page.goto("/#profile");
  const file = await pdfOf(page, `${RESUME} ${Date.now()}`);
  await page.route(/\/api\/resume$/, (route) => route.abort());
  await chooseFile(page).setInputFiles(file);
  await expect(toastSaying(page, /reach|connection|offline|wrong/i)).toBeVisible();
  await expect(page.locator(".modal")).toHaveCount(0);
  await page.unrouteAll();
  await page.route(/\/api\/resume$/, (route) =>
    route.request().method() === "GET" ? route.fulfill(failing(500, "Something went wrong. Please try again.")) : route.fallback(),
  );
  await chooseFile(page).setInputFiles(file);
  await expect(toastSaying(page, "Something went wrong. Please try again.")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".modal")).toHaveCount(0);
  await page.unrouteAll();
  await chooseFile(page).setInputFiles(file);
  await expect(actions(page)).toContainText("Looks right?", { timeout: 60_000 });
});

test("someone with no strong matches is told what to do, and Edit profile takes them there", async ({ page }) => {
  await matchedUser(page);
  await page.route(/\/api\/jobs\/yours/, (route) => route.fulfill({ json: { matches: [], nextCursor: null, total: 0 } }));
  await page.goto("/");
  await expect(heading(page, "No strong matches yet")).toBeVisible();
  await page.locator("button", { hasText: "Edit profile" }).click();
  await expect(heading(page, "Contact")).toBeVisible();
});

test("every address opens its own screen signed out, after a refresh, and with Back and Forward", async ({ page }) => {
  const screens = [
    ["/#jobs", () => card(page)],
    ["/#how", () => page.locator("#view h1")],
    ["/#profile", () => page.locator("button", { hasText: "No resume handy" })],
    ["/#privacy", () => heading(page, /Privacy/).first()],
  ] as const;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const [address, shown] of screens) {
    await page.goto(address);
    await expect(shown()).toBeVisible();
    await page.reload();
    await expect(shown()).toBeVisible();
    expect(new URL(page.url()).hash || "#jobs").toBe(address.slice(1));
  }
  for (const [address, shown] of [...screens].reverse().slice(1)) {
    await page.goBack();
    await expect.poll(() => new URL(page.url()).hash).toBe(address.slice(1));
    await expect(shown()).toBeVisible();
  }
  for (const [address, shown] of screens.slice(1)) {
    await page.goForward();
    await expect.poll(() => new URL(page.url()).hash).toBe(address.slice(1));
    await expect(shown()).toBeVisible();
  }
  await page.goto("/#nonsense");
  await expect(card(page)).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe("the smallest phone and the touch targets", () => {
  test.use({ viewport: { width: 320, height: 800 }, hasTouch: true, isMobile: true });
  test("nothing runs off a 320px screen, and every control is at least 44px to touch", async ({ page }) => {
    const check = async (where: string) => {
      const found = await page.evaluate((width) => {
        const wide = document.documentElement.scrollWidth - width;
        const small: string[] = [];
        const outside: string[] = [];
        for (const el of document.querySelectorAll<HTMLElement>("button, a[href], input:not([type=file])")) {
          const box = el.getBoundingClientRect();
          if (!box.width || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || box.width < 2) continue;
          const name = (el.innerText || el.id || el.className).replace(/\s+/g, " ").slice(0, 40);
          if (box.right > width + 1 || box.left < -1) outside.push(name);
          if (getComputedStyle(el).display !== "inline" && (box.height < 43.5 || box.width < 43.5))
            small.push(`${name} ${box.width}x${box.height}`);
        }
        return { wide, small, outside };
      }, page.viewportSize()!.width);
      expect(found, where).toEqual({ wide: 0, small: [], outside: [] });
    };
    for (const address of ["/#jobs", "/#how", "/#profile", "/#privacy"]) {
      await page.goto("about:blank");
      await page.goto(address);
      await expect(page.locator("#view h1")).toBeAttached();
      await page.waitForTimeout(1500);
      await check(address);
    }
    const { token } = await matchedUser(page);
    const first = (await callApi<{ matches: { jobId: string }[] }>("/jobs/yours", { token })).matches[0]!.jobId;
    await callApi(`/jobs/${first}/applied`, { token, method: "POST" });
    await page.goto("about:blank");
    await page.goto("/");
    await expect(card(page)).toBeVisible();
    await page.waitForTimeout(1500);
    await check("Jobs");
    await page.locator(".fbtn").click();
    await page.waitForTimeout(400);
    await check("Filters");
    await page.goto("/#profile");
    await expect(heading(page, "Contact")).toBeVisible();
    await page.waitForTimeout(800);
    await check("Profile");
  });
});

test("a search with punctuation finds a visitor's applied jobs, by the start of each word", async ({ page }) => {
  const jobs = [jobLike({}), jobLike({ jobId: "00000000-0000-4000-8000-000000000002", title: "Smart Meter Installer", company: "Beta" })];
  await page.route("**/api/jobs/more*", (route) => route.fulfill({ json: feedOf(jobs) }));
  await page.goto("/");
  for (const title of ["Electrician", "Smart Meter Installer"]) {
    const opened = page.context().waitForEvent("page");
    await cards(page).filter({ hasText: title }).locator("a.apply").click();
    await (await opened).close();
    await page.bringToFront();
    await expect(cards(page).filter({ hasText: title })).toHaveCount(0);
  }
  await tabOf(page, "applied").click();
  for (const [words, found] of [
    ["electrician, acme", ["Electrician"]],
    ["art", []],
    ["meter/beta", ["Smart Meter Installer"]],
  ] as const) {
    await searchBox(page).fill(words);
    await searchBox(page).press("Enter");
    await expect(cards(page).locator("h3")).toHaveText([...found]);
    await expect.poll(() => tabCount(page, "applied")).toBe(found.length);
  }
});

test("applying to a job found by a search with punctuation moves the counts", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  const searched = page.waitForResponse(/\/api\/jobs\/yours\?.*q=electrician/);
  await searchBox(page).fill("electrician,");
  await searchBox(page).press("Enter");
  const { counts } = (await (await searched).json()) as { counts: { yours: number } };
  await expect.poll(() => tabCount(page, "yours")).toBe(counts.yours);
  const before = await tabCount(page, "yours");
  const opened = page.context().waitForEvent("page");
  await card(page).locator("a.apply").click();
  await (await opened).close();
  await page.bringToFront();
  await expect.poll(() => tabCount(page, "applied")).toBe(1);
  expect(await tabCount(page, "yours")).toBe(before - 1);
});

test("every filter asks for its own jobs, several together, and shows which are on", async ({ page }) => {
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  await page.locator(".fbtn").click();
  const panel = page.locator(".filters");
  const names = await panel.locator(".fchip").allInnerTexts();
  expect(names).toEqual([
    ...["NSW", "VIC", "QLD", "SA", "WA", "TAS", "ACT", "NT"],
    ...["On-site", "Hybrid", "Remote"],
    ...["Full-time", "Part-time", "Casual", "Fixed-term", "Internship", "Graduate program"],
  ]);
  const asked = new Set<string>();
  for (const name of names) {
    const chip = panel.locator(".fchip").filter({ hasText: new RegExp(`^${name}$`) });
    const request = page.waitForRequest((sent) => /\/api\/jobs\/more\?.*(state|mode|type)=/.test(sent.url()));
    await chip.click();
    asked.add(new URL((await request).url()).searchParams.toString());
    await expect(chip).toHaveAttribute("data-pressed", "true");
    await expect(page.locator(".fbtn-n")).toHaveText("1");
    await chip.click();
    await expect(chip).toHaveAttribute("data-pressed", "false");
  }
  expect(asked.size).toBe(names.length);
  const both = page.waitForRequest(/state=VIC.*mode=hybrid|mode=hybrid.*state=VIC/);
  await panel.locator(".fchip", { hasText: "VIC" }).click();
  await panel.locator(".fchip", { hasText: "Hybrid" }).click();
  await both;
  await expect(page.locator(".fbtn-n")).toHaveText("2");
});

test("the same job applied to and moved back in two tabs ends in one place, with no error", async ({ page }) => {
  const { token } = await matchedUser(page);
  const other = await page.context().newPage();
  await page.goto("/");
  await other.goto("/");
  const jobId = (await card(page).getAttribute("data-id"))!;
  await expect(other.locator(`article.job[data-id="${jobId}"]`)).toBeVisible();
  for (const tab of [page, other]) {
    await tab.bringToFront();
    const row = tab.locator(`article.job[data-id="${jobId}"]`);
    const saved = tab.waitForResponse((response) => response.url().endsWith("/applied") && response.request().method() === "POST");
    const opened = tab.context().waitForEvent("page");
    await row.locator("a.apply").click();
    await (await opened).close();
    await tab.bringToFront();
    expect((await saved).ok()).toBe(true);
    await expect(row).toHaveCount(0);
  }
  for (const tab of [page, other]) {
    await tab.bringToFront();
    await tabOf(tab, "applied").click();
    await expect(tab.locator(`article.job[data-id="${jobId}"]`)).toBeVisible();
  }
  for (const tab of [page, other]) {
    await tab.bringToFront();
    const row = tab.locator(`article.job[data-id="${jobId}"]`);
    const saved = tab.waitForResponse((response) => response.url().endsWith("/applied") && response.request().method() === "DELETE");
    await row.locator("button", { hasText: "Move back" }).click();
    expect((await saved).ok()).toBe(true);
    await expect(row).toHaveCount(0);
  }
  const applied = await callApi<{ matches: unknown[] }>("/jobs/applied", { token });
  expect(applied.matches).toEqual([]);
});

test("the first press after typing a role counts, and the role is kept", async ({ page }) => {
  await page.goto("/#profile");
  await page.locator("button", { hasText: "No resume handy" }).click();
  const press = async (target: Locator) => {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(80);
    await page.mouse.up();
  };
  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator("#b-role").fill("Retail assistant");
  await press(page.locator(".seg", { hasText: "Mid" }));
  await expect(page.locator('.seg[data-checked="true"]')).toHaveText("Mid");
  await expect(removeChip(page, "Retail assistant")).toBeVisible();
  await page.locator("#b-role").fill("Visual merchandiser");
  await press(page.locator("button.choose", { hasText: "Create my profile" }));
  await expect(googleButton(page)).toBeVisible();
  await expect(removeChip(page, "Visual merchandiser")).toBeVisible();
});

test("the tabs fit on common phones with a count on each", async ({ page }) => {
  const { token } = await matchedUser(page);
  const { matches } = await callApi<{ matches: { jobId: string }[] }>("/jobs/yours", { token });
  for (const { jobId } of matches.slice(0, 12)) await callApi(`/jobs/${jobId}/applied`, { token, method: "POST" });
  for (const width of [320, 360, 375, 390, 412, 430]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await expect(tabOf(page, "applied")).toContainText("12");
    const [track, last] = await Promise.all([page.locator(".tabs").boundingBox(), tabOf(page, "applied").boundingBox()]);
    expect(last!.x + last!.width, `at ${width}px`).toBeLessThanOrEqual(track!.x + track!.width);
  }
});

test("the footer opens the privacy policy, its contents links go to their section, and Back to jobs returns", async ({ page }) => {
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  await expect(page.locator(".footer p")).toHaveText(`© ${new Date().getFullYear()} ApplyAhead`);
  const size = page.viewportSize()!;
  for (const width of [465, 500]) {
    await page.setViewportSize({ width, height: 800 });
    const profile = (await page.locator("#cta").boundingBox())!;
    expect(profile.x + profile.width, `at ${width}px`).toBeLessThanOrEqual(width - 8);
  }
  await page.setViewportSize(size);
  await page.locator(".flink", { hasText: "Privacy Policy" }).click();
  await expect(heading(page, "Privacy Policy")).toBeVisible();
  const contents = page.locator(".doc-toc .toc-link");
  for (const name of await contents.allInnerTexts()) {
    await contents.filter({ hasText: name }).click();
    await expect(page.locator(".pol-sec h2").filter({ hasText: new RegExp(`^${name}$`) })).toBeInViewport();
  }
  await page.locator(".doc-back a").click();
  await expect(card(page)).toBeVisible();
});

test("the menu, Log in, adding the basics and the profile all work from the keyboard", async ({ page }) => {
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  const menu = page.locator("#cta");
  await menu.click();
  await expect(menuItem(page, "Log in")).toBeVisible();
  await page.mouse.click(5, 400);
  await expect(page.locator("#pmenu")).toHaveCount(0);
  await menu.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(menuItem(page, "Log in")).toBeFocused();
  await page.route("**/auth/v1/authorize**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Google</title>" }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveTitle("Google");

  await page.goto("/#profile");
  await page.locator("button", { hasText: "No resume handy" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#b-role")).toBeFocused();
  await page.keyboard.type("Electrician");
  await page.keyboard.press("Enter");
  await expect(removeChip(page, "Electrician")).toBeVisible();

  await matchedUser(page);
  await page.goto("about:blank");
  await page.goto("/#profile");
  await expect(heading(page, "Contact")).toBeVisible();
  const reached = new Set<string>();
  for (let i = 0; i < 70; i++) {
    await page.keyboard.press("Tab");
    const name = await page.evaluate(() => {
      const el = document.activeElement as HTMLInputElement;
      return el === document.body
        ? ""
        : (el.innerText || el.placeholder || el.closest(".tag")?.textContent || el.labels?.[0]?.innerText || el.id || el.type).trim();
    });
    if (!name) break;
    reached.add(name);
  }
  expect([...reached]).toContain("Electrician");
  const all = [...reached].join(" | ");
  for (const wanted of [/Add/, /Phone/, /Institution/, /Privacy Policy/]) expect(all).toMatch(wanted);
  await removeChip(page, "Leading Hand Electrician").focus();
  await page.keyboard.press("Enter");
  const save = actions(page).locator("button", { hasText: "Save and rescore" });
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#jobs$/);
});

test("basics typed in one tab never replace the profile of someone who logs in on another", async ({ page }) => {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await confirmProfile(session.access_token);
  const other = await page.context().newPage();
  await other.goto("/");
  await page.goto("/#profile");
  await page.locator("button", { hasText: "No resume handy" }).click();
  await page.locator("#b-role").fill("Nurse");
  await page.locator("#b-role").press("Enter");
  await expect(removeChip(page, "Nurse")).toBeVisible();
  await storeSession(other, session);
  await other.reload();
  await expect(heading(page, "Contact")).toBeVisible();
  await expect(removeChip(page, "Electrician")).toBeVisible();
  await expect(removeChip(page, "Nurse")).toHaveCount(0);
  await expect(actions(page)).toHaveCount(0);
});

test("logging in with a resume read but never confirmed opens it for review, and a refresh keeps it", async ({ page }) => {
  const user = await newUser(page);
  await page.goto("/#profile");
  await chooseFile(page).setInputFiles(await pdfOf(page, `${RESUME} ${Date.now()}`));
  await expect(actions(page)).toContainText("Looks right?", { timeout: 60_000 });
  const roles = page.locator(".tag button");
  await expect(roles.first()).toBeVisible();
  const read = await roles.count();
  expect(read).toBeGreaterThan(0);

  const later = await page
    .context()
    .browser()!
    .newContext({ baseURL: new URL(page.url()).origin, viewport: page.viewportSize() });
  const back = await later.newPage();
  await back.goto("/");
  await back.locator("#cta").click();
  await signInAs(back, user.email, menuItem(back, "Log in"));
  for (let i = 0; i < 2; i++) {
    await expect(actions(back)).toContainText("Looks right?");
    await expect(back.locator(".tag button")).toHaveCount(read);
    await back.reload();
  }
  await later.close();
});

test("when the sign-in service can't be reached, or its code can't be loaded, the page says so and Try again recovers", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await confirmProfile(session.access_token);
  await page.goto("/#privacy");
  await storeSession(page, session, true);
  await page.goto("about:blank");
  await page.goto("/#profile");
  await removeChip(page, "Leading Hand Electrician").click();
  await expect(actions(page)).toContainText("You have unsaved changes");
  await page.route(/supabase-js|supabase_supabase/, (route) => route.abort());
  await page.reload();
  await expect(page.locator(".notice p")).toHaveText("We couldn’t reach ApplyAhead. Check your connection and try again.");
  await page.unrouteAll();
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => /^sb-.+-auth-token$/.test(name))!;
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), expires_at: 1000 }));
  });
  await page.route("**/auth/v1/token**", (route) => route.abort());
  await page.locator("button", { hasText: "Try again" }).click();
  await expect(page.locator("button", { hasText: "Try again" })).toHaveCount(0);
  await expect(page.locator(".notice p")).toHaveText("We couldn’t reach ApplyAhead. Check your connection and try again.", {
    timeout: 60_000,
  });
  await page.unrouteAll();
  await page.locator("button", { hasText: "Try again" }).click();
  await expect(actions(page)).toContainText("You have unsaved changes");
  await expect(removeChip(page, "Leading Hand Electrician")).toHaveCount(0);
});

test("Yours never says there are no matches when they were got ready while another tab was open", async ({ page }) => {
  await matchedUser(page);
  let loading = true;
  await page.route("**/api/jobs/loading", (route) => route.fulfill({ json: { loading } }));
  await page.route(/\/api\/jobs\/yours\?/, async (route) => {
    if (loading) return route.fulfill({ json: { matches: [], nextCursor: null, counts: { yours: 0, more: 10, applied: 0 } } });
    await new Promise((resolve) => setTimeout(resolve, 600));
    return route.fallback();
  });
  await page.goto("/");
  await expect(page.locator(".scan")).toHaveAttribute("data-state", "busy");
  await tabOf(page, "more").click();
  await expect(card(page)).toBeVisible();
  loading = false;
  await expect(page.locator(".scan")).toHaveAttribute("data-state", "done");
  await page.evaluate(() => {
    const note = () => {
      if (document.body.innerText.includes("No strong matches yet")) (window as unknown as { wrong: boolean }).wrong = true;
    };
    new MutationObserver(note).observe(document.body, { subtree: true, childList: true });
  });
  await tabOf(page, "yours").click();
  await expect(page.locator(".tile .num").first()).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { wrong?: boolean }).wrong)).toBeUndefined();
});

test("signing out clears the search and filters, so the next person starts with none", async ({ page }) => {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await confirmProfile(session.access_token);
  await page.goto("/#privacy");
  await storeSession(page, session, true);
  await page.goto("about:blank");
  await page.goto("/");
  await searchAndFilter(page);
  await page.locator("#avatar").click();
  await menuItem(page, "Sign out").click();
  await expect(toastSaying(page, "Signed out.")).toBeVisible();
  for (let i = 0; i < 2; i++) {
    await expect(card(page)).toBeVisible();
    await expect(searchBox(page)).toHaveValue("");
    await expect(page.locator(".fbtn")).toHaveAttribute("data-on", "false");
    await page.reload();
  }
});

test("saving a profile clears the search and filters, so the new matches open unfiltered", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await searchAndFilter(page);
  await page.locator("#avatar").click();
  await menuItem(page, "Your profile").click();
  await removeChip(page, "Leading Hand Electrician").click();
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await expect(page).toHaveURL(/#jobs$/);
  await expectNoSearchOrFilter(page);
});

test("a resume uploaded by mistake can be discarded, leaving the saved profile as it was", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/#profile");
  await expect(removeChip(page, "Leading Hand Electrician")).toBeVisible();
  const before = await page.locator(".tag button").allTextContents();
  await chooseFile(page).setInputFiles(await pdfOf(page, `${RESUME} ${Date.now()}`));
  await expect(actions(page)).toContainText("Looks right?", { timeout: 60_000 });
  await actions(page).locator("button", { hasText: "Discard" }).click();
  for (let i = 0; i < 2; i++) {
    await expect(removeChip(page, "Leading Hand Electrician")).toBeVisible();
    await expect(page.locator(".tag button")).toHaveCount(before.length);
    await expect(actions(page)).toHaveCount(0);
    await page.reload();
  }
});

async function askToCreate(page: Page, role: string): Promise<void> {
  await page.goto("/#profile");
  await page.locator("button", { hasText: "No resume handy" }).click();
  await page.locator("#b-role").fill(role);
  await page.locator("#b-role").press("Enter");
  await page.locator("button", { hasText: "Create my profile" }).click();
  await expect(page.locator(".modal h2", { hasText: "Sign in to save your profile" })).toBeVisible();
}
const savedRoles = async (token: string) =>
  (await callApi<{ profile: { wanted_roles: string[] } | null }>("/profile", { token })).profile?.wanted_roles;

test("creating a profile while signed out never replaces the one already saved for that account", async ({ page }) => {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const { access_token: token } = await sessionFor(user.email);
  await confirmProfile(token);
  await askToCreate(page, "Nurse");
  await signInAs(page, user.email);
  await expect(toastSaying(page, `Signed in as ${user.email}.`)).toBeVisible();
  await expect(removeChip(page, "Leading Hand Electrician")).toBeVisible();
  await expect(removeChip(page, "Nurse")).toHaveCount(0);
  expect(await savedRoles(token)).toEqual(["Electrician", "Leading Hand Electrician"]);
});

test("signing in on another tab saves the basics waiting in this one only when the account has no profile", async ({ page }) => {
  for (const has of [true, false]) {
    const user = await createUser("flows");
    madeUsers.push(user.id);
    const session = await sessionFor(user.email);
    if (has) await confirmProfile(session.access_token);
    await page.goto("about:blank");
    await askToCreate(page, "Electrician");
    const other = await page.context().newPage();
    await other.goto("/#privacy");
    await storeSession(other, session, true);
    await expect(page.locator(".modal")).toHaveCount(0);
    await expect(page).toHaveURL(/#jobs$/);
    await page.waitForTimeout(1000);
    await expect.poll(() => savedRoles(session.access_token)).toEqual(has ? ["Electrician", "Leading Hand Electrician"] : ["Electrician"]);
    await other.evaluate(() => localStorage.clear());
    await other.close();
    await page.evaluate(() => sessionStorage.clear());
  }
});

test("Log in goes straight to Google once, and when it can't be started a message says so and Log in works again", async ({ page }) => {
  let fail = () => {};
  const held = new Promise<void>((resolve) => (fail = resolve));
  let tries = 0;
  await page.route(/supabase-js|supabase_supabase/, async (route) => {
    tries++;
    await held;
    await route.abort();
  });
  await page.route("**/auth/v1/authorize**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Google</title>" }));
  await page.goto("/");
  await page.locator("#cta").click();
  await menuItem(page, "Log in").click();
  await page.locator("#cta").click();
  await expect(menuItem(page, "Log in")).toBeDisabled();
  await expect(menuItem(page, "Create profile")).toBeEnabled();
  await menuItem(page, "Log in").click({ force: true });
  await expect(page.locator(".modal")).toHaveCount(0);
  expect(tries).toBe(1);
  fail();
  await expect(toastSaying(page, "We couldn’t sign you in. Refresh the page and try again.")).toBeVisible();
  await page.unroute(/supabase-js|supabase_supabase/);
  await menuItem(page, "Log in").click();
  await expect(page).toHaveTitle("Google");
});

test("signing out on another tab stops a resume being read, and leaves nothing from it", async ({ page }) => {
  await newUser(page);
  await page.goto("/#profile");
  let reading = false;
  await page.route(/\/api\/resume$/, (route) =>
    reading && route.request().method() === "GET" ? route.fulfill({ json: { status: "parsing", profile: null } }) : route.fallback(),
  );
  const file = await pdfOf(page, `${RESUME} ${Date.now()}`);
  reading = true;
  await chooseFile(page).setInputFiles(file);
  await expect(page.locator(".modal h2", { hasText: "Reading your resume" })).toBeVisible();
  const other = await page.context().newPage();
  await other.route(/\/api\/resume$/, (route) => route.fulfill(failing(404, "No resume")));
  await other.goto("/");
  await other.locator("#avatar").click();
  await menuItem(other, "Sign out").click();
  await expect(toastSaying(page, "You’ve been signed out.")).toBeVisible();
  await expect(page.locator(".modal")).toHaveCount(0);
  reading = false;
  await page.waitForTimeout(6000);
  await expect(page.locator(".tag button")).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain("Electrician");
});

test("losing the connection for a while as a resume is read doesn't lose it", async ({ page }) => {
  await newUser(page);
  await page.goto("/#profile");
  const file = await pdfOf(page, `${RESUME} ${Date.now()}`);
  let offline = false;
  await page.route(/\/api\/resume$/, (route) =>
    offline && route.request().method() === "GET" ? route.abort("internetdisconnected") : route.fallback(),
  );
  const uploaded = page.waitForResponse((res) => res.request().method() === "POST" && res.url().endsWith("/api/resume"));
  await chooseFile(page).setInputFiles(file);
  await uploaded;
  offline = true;
  await page.waitForTimeout(15_000);
  await expect(page.locator(".modal h2", { hasText: "Reading your resume" })).toBeVisible();
  offline = false;
  await expect(page.locator(".fbar")).toContainText("Looks right?", { timeout: 60_000 });
});

test("a resume that finishes after the page gave up on it opens for review, not the basics typed before it", async ({ page }) => {
  const { token } = await newUser(page);
  await page.goto("/#profile");
  await page.locator("button", { hasText: "No resume handy" }).click();
  await page.locator("#b-role").fill("Nurse");
  await page.locator("#b-role").press("Enter");
  await expect(removeChip(page, "Nurse")).toBeVisible();
  await page.route(/\/api\/resume$/, (route) =>
    route.request().method() === "GET" ? route.fulfill(failing(500, "Something went wrong. Please try again.")) : route.fallback(),
  );
  await chooseFile(page).setInputFiles(await pdfOf(page, `${RESUME} ${Date.now()}`));
  await expect(toastSaying(page, "Something went wrong. Please try again.")).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await callApi<{ status: string }>("/resume", { token })).status, { timeout: 60_000 }).toBe("ready");
  await page.unrouteAll();
  await page.waitForTimeout(600);
  await page.reload();
  await expect(actions(page)).toContainText("Looks right?");
  await expect(page.locator(".tag", { hasText: "Electrician" }).locator("button").first()).toBeVisible();
  await expect(removeChip(page, "Nurse")).toHaveCount(0);
});

test("Discard does nothing while the profile is being saved", async ({ page }) => {
  const { token } = await matchedUser(page);
  await page.goto("/#profile");
  await removeChip(page, "Leading Hand Electrician").click();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/profile/confirm", async (route) => {
    await held;
    await route.fallback();
  });
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await actions(page).locator("button", { hasText: "Discard" }).dispatchEvent("click");
  await page.waitForTimeout(300);
  await expect(removeChip(page, "Leading Hand Electrician")).toHaveCount(0);
  release();
  await expect(page).toHaveURL(/#jobs$/);
  expect(await savedRoles(token)).toEqual(["Electrician"]);
});

test("a page whose code can't be loaded says so, with the menu still there, and Try again opens it", async ({ page }) => {
  const pages = /\/view\/(HowPage|PrivacyPage|AddProfilePage)\.tsx/;
  for (const [address, title] of [
    ["/#how", "Shortlisted for you"],
    ["/#privacy", "Privacy Policy"],
    ["/#profile", "Your dream job is one upload away"],
  ] as const) {
    await page.route(pages, (route) => route.abort());
    await page.goto("about:blank");
    await page.goto(address);
    await expect(heading(page, "We couldn’t load this page")).toBeVisible();
    await expect(page.locator("#cta")).toBeVisible();
    await page.unrouteAll();
    await page.locator("button", { hasText: "Try again" }).click();
    await expect(heading(page, "We couldn’t load this page")).toHaveCount(0);
    await expect(heading(page, title)).toBeVisible();
  }
});

test("a page whose code is slow to load shows placeholders, not an empty card", async ({ page }) => {
  await page.route(/\/view\/HowPage\.tsx/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await route.fallback();
  });
  await page.goto("/#how", { waitUntil: "commit" });
  await expect(page.locator("#view .skel").first()).toBeVisible();
  await expect(heading(page, "Shortlisted for you")).toBeVisible();
  await expect(page.locator("#view .skel")).toHaveCount(0);
});

const comeBack = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
const saveAs = (token: string, roles: string[]) => confirmProfile(token, { ...PROFILE, wanted_roles: roles });

test("coming back to a page opened before the profile was changed elsewhere shows the new one, and never saves over it", async ({
  page,
}) => {
  const { token } = await newUser(page);
  await page.goto("/#profile");
  await expect(page.locator("button", { hasText: "No resume handy" })).toBeVisible();
  await saveAs(token, ["Electrician"]);
  await comeBack(page);
  await expect(removeChip(page, "Electrician")).toBeVisible();
  await expect(actions(page)).toHaveCount(0);
  await saveAs(token, ["Electrician", "Leading Hand Electrician"]);
  await comeBack(page);
  await expect(removeChip(page, "Leading Hand Electrician")).toBeVisible();
  await expect(actions(page)).toHaveCount(0);
  await removeChip(page, "Electrician").click();
  await comeBack(page);
  await page.waitForTimeout(500);
  await expect(actions(page)).toContainText("You have unsaved changes");
  await expect(removeChip(page, "Electrician")).toHaveCount(0);
});

test("Create my profile on a page opened before one was made elsewhere opens that one instead of replacing it", async ({ page }) => {
  const { token } = await newUser(page);
  await page.goto("/#profile");
  await page.locator("button", { hasText: "No resume handy" }).click();
  await page.locator("#b-role").fill("Nurse");
  await page.locator("#b-role").press("Enter");
  await saveAs(token, ["Electrician"]);
  await page.locator("button", { hasText: "Create my profile" }).click();
  await expect(removeChip(page, "Electrician")).toBeVisible();
  await expect(toastSaying(page, "You already have a profile, so we’ve opened it.")).toBeVisible();
  await expect(removeChip(page, "Nurse")).toHaveCount(0);
  expect(await savedRoles(token)).toEqual(["Electrician"]);
});

const holdSave = async (page: Page) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/profile/confirm", async (route) => {
    await held;
    await route.fallback();
  });
  return () => release();
};

test("signing out while a profile is being saved leaves none of it on the page or the device", async ({ page }) => {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await confirmProfile(session.access_token);
  await page.goto("/#privacy");
  await storeSession(page, session, true);
  await page.goto("about:blank");
  await page.goto("/#profile");
  await removeChip(page, "Leading Hand Electrician").click();
  const release = await holdSave(page);
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await page.locator("#avatar").click();
  await menuItem(page, "Sign out").click();
  await expect(toastSaying(page, "Signed out.")).toBeVisible();
  const answered = page.waitForResponse("**/api/profile/confirm");
  release();
  await answered;
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain("Electrician");
  await page.locator("#cta").click();
  await menuItem(page, "Create profile").click();
  await expect(chooseFile(page)).toBeAttached();
  await expect(page.locator(".tag button")).toHaveCount(0);
});

test("what's typed while a profile is being saved is kept, still to save", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/#profile");
  await removeChip(page, "Leading Hand Electrician").click();
  const release = await holdSave(page);
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await page.locator("#c-location").fill("Ipswich QLD");
  release();
  await expect(page).toHaveURL(/#jobs$/);
  await page.locator("#avatar").click();
  await menuItem(page, "Your profile").click();
  await expect(page.locator("#c-location")).toHaveValue("Ipswich QLD");
  await expect(actions(page)).toContainText("You have unsaved changes");
});

test("when the browser won't store an application, a visitor is told and the job goes back", async ({ page }) => {
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "applyahead:clicked") throw new DOMException("full", "QuotaExceededError");
      set.call(this, key, value);
    };
  });
  await page.context().route(/^https?:\/\/(?!localhost)/, (route) => route.fulfill({ contentType: "text/html", body: "job" }));
  await page.goto("/");
  const title = await card(page).locator("h3").innerText();
  await card(page).locator("a.apply").click();
  await page.bringToFront();
  await expect(toastSaying(page, "Your browser didn’t let us save this job to Applied.")).toBeVisible();
  await expect(card(page).locator("h3")).toHaveText(title);
  await expect(page.locator('.tabs [data-tab="applied"] .tab-n')).toHaveCount(0);
});

test("an open page whose account is swapped for another's keeps nothing of the first person's", async ({ page }) => {
  const first = await createUser("flows");
  const second = await createUser("flows");
  madeUsers.push(first.id, second.id);
  const session = await sessionFor(first.email);
  await confirmProfile(session.access_token);
  await page.goto("/#privacy");
  await storeSession(page, session, true);
  await page.goto("about:blank");
  await page.goto("/#profile");
  await expect(removeChip(page, "Leading Hand Electrician")).toBeVisible();
  await page.evaluate((by) => {
    const click = (jobId: string, by?: string) => ({ job: { jobId, title: jobId }, by });
    localStorage.setItem("applyahead:clicked", JSON.stringify([click("theirs", by), click("visitor")]));
  }, first.id);
  await storeSession(page, await sessionFor(second.email), true);
  await comeBack(page);
  await page.locator("button", { hasText: "No resume handy" }).click();
  await expect(page.locator("#b-role")).toBeVisible();
  await expect(page.locator(".tag button")).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain("Leading Hand");
  expect(await page.evaluate(() => localStorage.getItem("applyahead:clicked"))).toBe('[{"job":{"jobId":"visitor","title":"visitor"}}]');
});

test("signing out clears which jobs were tailored and seen", async ({ page }) => {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await confirmProfile(session.access_token);
  await page.goto("/#privacy");
  await storeSession(page, session, true);
  await page.goto("about:blank");
  await page.context().route(/chatgpt\.com|claude\.ai/, (route) => route.fulfill({ contentType: "text/html", body: "AI" }));
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("seen"))).not.toBeNull();
  await tabOf(page, "more").click();
  await card(page).locator("button.tailor").click();
  await tailorModal(page).locator(".tl-ai a", { hasText: "ChatGPT" }).click();
  await page.bringToFront();
  await page.keyboard.press("Escape");
  await expect(page.locator("article.job").filter({ hasText: "Tailored" })).toHaveCount(1);
  await page.locator("#avatar").click();
  await menuItem(page, "Sign out").click();
  await expect(toastSaying(page, "Signed out.")).toBeVisible();
  await expect(card(page)).toBeVisible();
  await expect(page.locator("article.job").filter({ hasText: "Tailored" })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("seen"))).toBeNull();
});

test("a page left open while a new version goes live can still sign in", async ({ page }) => {
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  await page.waitForTimeout(6000);
  await page.route("**/*", (route) => (route.request().resourceType() === "script" ? route.fulfill({ status: 404 }) : route.fallback()));
  const google = page.waitForRequest("**/auth/v1/authorize**", { timeout: 15_000 });
  await logInTo(page, "error=access_denied");
  await google;
});

test("signing out before making a profile leaves none of their applied jobs for the next person", async ({ page }) => {
  await newUser(page);
  const next = await createUser("flows");
  madeUsers.push(next.id);
  const session = await sessionFor(next.email);
  await confirmProfile(session.access_token);
  await page.goto("/");
  const opened = page.waitForEvent("popup");
  await card(page).locator("a.apply").click();
  await (await opened).close();
  await page.bringToFront();
  await expect.poll(() => tabCount(page, "applied")).toBe(1);
  await tabOf(page, "applied").click();
  await expect(card(page)).toBeVisible();
  await page.locator("#avatar").click();
  await menuItem(page, "Sign out").click();
  await expect(toastSaying(page, "Signed out.")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator('.tabs [data-tab="applied"] .tab-n')).toHaveCount(0);
  await storeSession(page, session, true);
  await page.reload();
  await expect(tabOf(page, "yours")).toHaveAttribute("data-selected", "true");
  await expect(card(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("applyahead:clicked"))).toBe("[]");
  const { matches } = await callApi<{ matches: unknown[] }>("/jobs/applied", { token: session.access_token });
  expect(matches).toEqual([]);
});

test("signing out before making a profile keeps the jobs applied to before logging in", async ({ page }) => {
  const apply = async () => {
    const jobId = (await card(page).getAttribute("data-id"))!;
    const opened = page.waitForEvent("popup");
    await card(page).locator("a.apply").click();
    await (await opened).close();
    await page.bringToFront();
    await expect(page.locator(`article.job[data-id="${jobId}"]`)).toHaveCount(0);
    return jobId;
  };
  await page.goto("/");
  const before = await apply();
  await newUser(page);
  await page.reload();
  await expect(page.locator("#avatar")).toBeVisible();
  await expect(card(page)).toBeVisible();
  await apply();
  await expect.poll(() => tabCount(page, "applied")).toBe(2);
  await page.locator("#avatar").click();
  await menuItem(page, "Sign out").click();
  await expect(toastSaying(page, "Signed out.")).toBeVisible();
  await expect.poll(() => tabCount(page, "applied")).toBe(1);
  await tabOf(page, "applied").click();
  await expect(cards(page)).toHaveCount(1);
  await expect(card(page)).toHaveAttribute("data-id", before);
});

test("jobs a visitor applied to are in Applied once they sign in, and no longer kept on the device", async ({ page }) => {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await confirmProfile(session.access_token);
  await page.goto("/");
  const jobId = (await card(page).getAttribute("data-id"))!;
  const opened = page.waitForEvent("popup");
  await card(page).locator("a.apply").click();
  await (await opened).close();
  await page.bringToFront();
  await expect(page.locator(`article.job[data-id="${jobId}"]`)).toHaveCount(0);
  const { matches } = await callApi<{ matches: { jobId: string }[] }>("/jobs/yours", { token: session.access_token });
  await page.evaluate((job) => {
    const clicks = JSON.parse(localStorage.getItem("applyahead:clicked")!);
    localStorage.setItem("applyahead:clicked", JSON.stringify([...clicks, { job, at: new Date().toISOString() }]));
  }, matches[0]!);
  await storeSession(page, session, true);
  await page.reload();
  await expect(card(page)).toBeVisible();
  await expect(tabOf(page, "applied")).toContainText("2");
  await expect(page.locator(`article.job[data-id="${matches[0]!.jobId}"]`)).toHaveCount(0);
  await tabOf(page, "applied").click();
  await expect(page.locator(`article.job[data-id="${jobId}"]`)).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("applyahead:clicked"))).toBe("[]");
});

test("the count on Why you're ahead follows Apply, and shows none while matches are being prepared", async ({ page }) => {
  await matchedUser(page);
  await page.context().route(/^https?:\/\/(?!localhost)/, (route) => route.fulfill({ contentType: "text/html", body: "job" }));
  const shortlisted = page.locator(".stat").filter({ hasText: "shortlisted for you" }).locator("b");
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  const before = await tabCount(page, "yours");
  const saved = page.waitForResponse((response) => response.url().endsWith("/applied"));
  await card(page).locator("a.apply").click();
  await page.bringToFront();
  await saved;
  await comeBack(page);
  await expect.poll(() => tabCount(page, "yours")).toBe(before - 1);
  await page.locator("#nav-how").click();
  await expect(shortlisted).toHaveText((before - 1).toLocaleString("en-AU"));
  await page.route("**/api/jobs/loading", (route) => route.fulfill({ json: { loading: true } }));
  await page.locator("#nav-jobs").click();
  await expect(page.locator(".scan")).toHaveAttribute("data-state", "busy");
  await page.locator("#nav-how").click();
  await expect(shortlisted).toHaveText("—");
});

test("a visitor's Applied count includes a job applied to in another tab", async ({ page }) => {
  await page.context().route(/^https?:\/\/(?!localhost)/, (route) => route.fulfill({ contentType: "text/html", body: "job" }));
  const other = await page.context().newPage();
  await other.goto("/");
  await expect(card(other)).toBeVisible();
  await page.goto("/");
  await card(page).locator("a.apply").click();
  await page.bringToFront();
  await expect.poll(() => tabCount(page, "applied")).toBe(1);
  await tabOf(other, "applied").click();
  await expect(card(other)).toBeVisible();
  await expect.poll(() => tabCount(other, "applied")).toBe(1);
});

test("basics waiting here don't confirm a resume no one has reviewed, when signing in on another tab", async ({ page }) => {
  const user = await newUser(page);
  await page.goto("/#profile");
  await chooseFile(page).setInputFiles(await pdfOf(page, `${RESUME} ${Date.now()}`));
  await expect(actions(page)).toContainText("Looks right?", { timeout: 60_000 });
  const session = await sessionFor(user.email);
  const visitor = await page
    .context()
    .browser()!
    .newContext({ baseURL: new URL(page.url()).origin, viewport: page.viewportSize() });
  const waiting = await visitor.newPage();
  await askToCreate(waiting, "Nurse");
  const other = await visitor.newPage();
  await other.goto("/#privacy");
  await storeSession(other, session, true);
  await expect(actions(waiting)).toContainText("Looks right?");
  await expect(waiting).toHaveURL(/#profile$/);
  expect(await savedRoles(session.access_token)).toBeUndefined();
  await visitor.close();
});

test("an upload that fails after signing in leaves the saved profile as it was", async ({ page }) => {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const { access_token: token } = await sessionFor(user.email);
  await confirmProfile(token);
  await page.goto("/#profile");
  const file = await pdfOf(page, `${RESUME} ${Date.now()}`);
  await page.route(/\/api\/resume$/, (route) =>
    route.request().method() === "POST" ? route.fulfill(failing(429, "That’s five resumes today.")) : route.fallback(),
  );
  await chooseFile(page).setInputFiles(file);
  await expect(page.locator(".modal h2", { hasText: "Sign in to save your profile" })).toBeVisible();
  await signInAs(page, user.email);
  await expect(toastSaying(page, "That’s five resumes today.")).toBeVisible();
  for (let i = 0; i < 2; i++) {
    await expect(removeChip(page, "Leading Hand Electrician")).toBeVisible();
    await expect(actions(page)).toHaveCount(0);
    await page.reload();
  }
});

test("a role just added stays open, with its dates, after a look at another tab", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/#profile");
  await section(page, "Experience").locator(".addlink").click();
  await section(page, "Experience").locator(".addlink").click();
  await page.locator("#e2t").fill(" ");
  const read = page.waitForResponse((response) => response.url().endsWith("/api/profile"));
  await comeBack(page);
  await read;
  await page.waitForTimeout(500);
  await expect(page.locator("#e2t")).toBeVisible();
  await page.locator("#e2s").fill("Feb 2021");
  await page.locator("#e2e").fill("Mar 2022");
  await expect(actions(page)).toContainText("You have unsaved changes");
});

test("too many achievements or certifications, or half a year, are refused with the reason, and nothing is sent", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/#profile");
  const sent: string[] = [];
  page.on("request", (request) => request.url().endsWith("/profile/confirm") && sent.push(request.url()));
  const save = () => actions(page).locator("button", { hasText: "Save and rescore" }).click();
  const lines = (count: number) => Array.from({ length: count }, (_, i) => `Licence ${i + 1}`).join("\n");
  await page.locator("#p-cert").fill(lines(9));
  await save();
  await expect(toastSaying(page, "You can have up to 8 certifications. Remove 1 to save.")).toBeVisible();
  await page.locator("#p-cert").fill(lines(8));
  await page.locator("#p-ach").fill(lines(14));
  await save();
  await expect(toastSaying(page, "You can have up to 12 achievements. Remove 2 to save.")).toBeVisible();
  await page.locator("#p-ach").fill(lines(12));
  await page.locator("#p-yr").fill("26");
  await save();
  await expect(toastSaying(page, "Write the graduation year in full, like 2027.")).toBeVisible();
  expect(sent).toEqual([]);
  await page.locator("#p-yr").fill("2027");
  await save();
  await expect(page).toHaveURL(/#jobs$/);
});

test("signing out while Create my profile checks for one leaves nothing of it", async ({ page }) => {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await page.goto("/#privacy");
  await storeSession(page, session, true);
  await page.goto("about:blank");
  await page.goto("/#profile");
  await page.locator("button", { hasText: "No resume handy" }).click();
  await page.locator("#b-role").fill("Nurse");
  await page.locator("#b-role").press("Enter");
  await saveAs(session.access_token, ["Electrician"]);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/profile$/, async (route) => {
    await held;
    await route.fallback();
  });
  await page.locator("button", { hasText: "Create my profile" }).click();
  await page.locator("#avatar").click();
  await menuItem(page, "Sign out").click();
  await expect(toastSaying(page, "Signed out.")).toBeVisible();
  const answered = page.waitForResponse(/\/api\/profile$/);
  release();
  await answered;
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toMatch(/Electrician|Nurse/);
  await page.locator("#cta").click();
  await menuItem(page, "Create profile").click();
  await expect(chooseFile(page)).toBeAttached();
  await page.locator("button", { hasText: "No resume handy" }).click();
  await expect(page.locator("#b-role")).toBeVisible();
  await expect(page.locator(".tag button")).toHaveCount(0);
});

test("a project's description can start with a link, and a title that's cleared stays cleared", async ({ page }) => {
  const { token } = await matchedUser(page);
  const saved = async () =>
    (await callApi<{ profile: { projects: { name: string; description: string }[] } }>("/profile", { token })).profile.projects.map(
      ({ name, description }) => [name, description],
    );
  const save = async () => {
    await actions(page).locator("button", { hasText: "Save and rescore" }).click();
    await expect(page).toHaveURL(/#jobs$/);
    await page.goto("/#profile");
  };
  await page.goto("/#profile");
  await section(page, "Projects").locator(".addlink").click();
  await page.locator("#p0d").pressSequentially("https://github.com/me/x");
  await expect(page.locator("#p0")).toHaveValue("");
  await expect(page.locator("#p0d")).toHaveValue("https://github.com/me/x");
  await save();
  expect(await saved()).toEqual([["", "https://github.com/me/x"]]);
  await page.reload();
  await section(page, "Projects").locator(".rowbtn").first().click();
  await expect(page.locator("#p0")).toHaveValue("");
  await page.locator("#p0").fill("Scraper");
  await save();
  expect(await saved()).toEqual([["Scraper", "https://github.com/me/x"]]);
  await page.reload();
  await section(page, "Projects").locator(".rowbtn").first().click();
  await page.locator("#p0").fill("");
  await save();
  expect(await saved()).toEqual([["", "https://github.com/me/x"]]);
});

test("a middle click on Apply in the Tailor modal moves the job to Applied too", async ({ page }) => {
  await matchedUser(page);
  await page.context().route(/^https?:\/\/(?!localhost)/, (route) => route.fulfill({ contentType: "text/html", body: "page" }));
  await page.goto("/");
  await card(page).locator("button.tailor").click();
  await tailorModal(page).locator(".tl-ai a", { hasText: "ChatGPT" }).click();
  await page.bringToFront();
  await tailorModal(page).locator(".tl-apply").click({ button: "middle" });
  await page.bringToFront();
  await expect(toastSaying(page, "Saved to Applied.")).toBeVisible();
  await expect.poll(() => tabCount(page, "applied")).toBe(1);
});

test("a visitor's More roles count is the list's length when one of their applied jobs has closed", async ({ page }) => {
  await page.goto("/");
  const { jobs } = await callApi<{ jobs: { jobId: string; title: string }[] }>("/jobs/more");
  const words = jobs[0]!.title;
  await page.evaluate((job) => localStorage.setItem("applyahead:clicked", JSON.stringify([{ at: new Date().toISOString(), job }])), {
    ...jobs[0]!,
    jobId: "closed",
  });
  await page.reload();
  await searchBox(page).fill(words);
  await searchBox(page).press("Enter");
  await expect.poll(() => tabCount(page, "applied")).toBe(1);
  const { total } = await callApi<{ total: number }>(`/jobs/more?q=${encodeURIComponent(words)}`);
  for (let i = 0; i < 40 && (await page.locator("article.job").count()) < total; i++) {
    await page.mouse.wheel(0, 4000);
    await page.waitForTimeout(200);
  }
  await expect(page.locator("article.job")).toHaveCount(total);
  await expect.poll(() => tabCount(page, "more")).toBe(total);
});

test("the count on Why you're ahead appears there once the matches are ready", async ({ page }) => {
  await matchedUser(page);
  let loading = true;
  await page.route("**/api/jobs/loading", (route) => route.fulfill({ json: { loading } }));
  await page.goto("/");
  await expect(page.locator(".scan")).toHaveAttribute("data-state", "busy");
  await page.locator("#nav-how").click();
  const shortlisted = page.locator(".stat").filter({ hasText: "shortlisted for you" }).locator("b");
  await expect(shortlisted).toHaveText("—");
  loading = false;
  await expect(shortlisted).toHaveText(/^\d[\d,]*$/, { timeout: 15_000 });
});

test("an old answer arriving after a save doesn't bring the old profile back", async ({ page }) => {
  const { token } = await matchedUser(page);
  const old = await callApi<object>("/profile", { token });
  await page.goto("/#profile");
  await removeChip(page, "Leading Hand Electrician").click();
  const release = await holdSave(page);
  let answer = () => {};
  const later = new Promise<void>((resolve) => (answer = resolve));
  await page.route(/\/api\/profile$/, async (route) => {
    await later;
    await route.fulfill({ json: old });
  });
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await comeBack(page);
  await page.waitForTimeout(300);
  release();
  await expect(page).toHaveURL(/#jobs$/);
  answer();
  await page.waitForTimeout(500);
  await page.locator("#avatar").click();
  await menuItem(page, "Your profile").click();
  await expect(removeChip(page, "Electrician")).toBeVisible();
  await expect(removeChip(page, "Leading Hand Electrician")).toHaveCount(0);
});

test("an account swapped and swapped back before it loads still opens", async ({ page }) => {
  const first = await createUser("flows");
  const second = await createUser("flows");
  madeUsers.push(first.id, second.id);
  const [mine, theirs] = [await sessionFor(first.email), await sessionFor(second.email)];
  await confirmProfile(mine.access_token);
  await page.goto("/#privacy");
  await storeSession(page, mine, true);
  await page.goto("about:blank");
  await page.goto("/#profile");
  await expect(removeChip(page, "Leading Hand Electrician")).toBeVisible();
  await page.route(/\/api\/profile$/, (route) =>
    route.request().headers().authorization === `Bearer ${theirs.access_token}` ? undefined : route.fallback(),
  );
  await storeSession(page, theirs, true);
  await comeBack(page);
  await expect(page.locator('section.profile[data-busy="true"]')).toBeAttached();
  await storeSession(page, mine, true);
  await comeBack(page);
  await expect(removeChip(page, "Leading Hand Electrician")).toBeVisible();
});

test("a page brought back after signing out elsewhere opens signed out", async ({ page }) => {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await confirmProfile(session.access_token);
  await page.goto("/#privacy");
  await storeSession(page, session, true);
  await page.goto("about:blank");
  await page.goto("/#profile");
  await expect(removeChip(page, "Leading Hand Electrician")).toBeVisible();
  await page.evaluate(() => localStorage.clear());
  await comeBack(page);
  await expect(toastSaying(page, "You’ve been signed out.")).toBeVisible();
  await expect(removeChip(page, "Leading Hand Electrician")).toHaveCount(0);
});

test("a PDF whose name has no ending is read like any other", async ({ page }) => {
  await newUser(page);
  await page.goto("/#profile");
  const { buffer } = await pdfOf(page, `${RESUME} ${Date.now()}`);
  await chooseFile(page).setInputFiles({ name: "My Resume", mimeType: "application/pdf", buffer });
  await expect(actions(page)).toContainText("Looks right?", { timeout: 60_000 });
});

test("an answer cut off partway says the connection failed, and Try again loads it", async ({ page }) => {
  await page.route(/\/api\/jobs\/more/, (route) => route.fulfill({ contentType: "application/json", body: '{"jobs":[{"jobId":' }));
  await page.goto("/");
  await expect(page.locator(".notice p")).toHaveText("We couldn’t reach ApplyAhead. Check your connection and try again.");
  await page.unrouteAll();
  await page.locator("button", { hasText: "Try again" }).click();
  await expect(card(page)).toBeVisible();
});

test("a middle click on ChatGPT marks the job Tailored too", async ({ page }) => {
  await matchedUser(page);
  await page.context().route(/chatgpt\.com|claude\.ai/, (route) => route.fulfill({ contentType: "text/html", body: "AI" }));
  await page.goto("/");
  await card(page).locator("button.tailor").click();
  await tailorModal(page).locator(".tl-ai a", { hasText: "ChatGPT" }).click({ button: "middle" });
  await page.bringToFront();
  await expect(tailorModal(page)).toContainText("Opened in ChatGPT");
  await page.keyboard.press("Escape");
  await expect(card(page)).toContainText("Tailored");
});

test("Apply and Save just after the session runs out renew it first, and work", async ({ page }) => {
  const user = await createUser("flows");
  madeUsers.push(user.id);
  const session = await sessionFor(user.email);
  await confirmProfile(session.access_token);
  await page.goto("/#privacy");
  await storeSession(page, session, true);
  await page.goto("about:blank");
  await page.context().route(/^https?:\/\/(?!localhost|127\.)/, (route) => route.fulfill({ contentType: "text/html", body: "job" }));
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  const used = new Set<string>([session.access_token]);
  await page.route(/\/applied$|\/profile\/confirm$/, async (route) => {
    const token = route.request().headers().authorization!.slice(7);
    if (used.has(token)) return route.fulfill(failing(401, "Sign in to continue."));
    used.add(token);
    return route.fallback();
  });
  const runOut = () =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((name) => /^sb-.+-auth-token$/.test(name))!;
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), expires_at: 1000 }));
    });
  await runOut();
  await card(page).locator("a.apply").click();
  await page.bringToFront();
  await expect(toastSaying(page, "Saved to Applied.")).toBeVisible();
  await expect.poll(() => tabCount(page, "applied")).toBe(1);
  await page.waitForTimeout(1200);
  expect(await tabCount(page, "applied")).toBe(1);
  await page.locator("#avatar").click();
  await menuItem(page, "Your profile").click();
  await removeChip(page, "Leading Hand Electrician").click();
  await runOut();
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await expect(page).toHaveURL(/#jobs$/);
  expect(await savedRoles(session.access_token)).toEqual(["Electrician"]);
});

test("a score ring sweeps and counts up to its score the first time it scrolls into view, and stays full after", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await expect(page.locator(".scan")).toHaveCount(0, { timeout: 60_000 });
  const ring = page.locator("article.job .tile .ring").nth(8);
  await expect(ring).toHaveClass("ring waiting");
  await expect(ring.locator(".num")).toHaveText("0");
  await ring.scrollIntoViewIfNeeded();
  await expect(ring).toHaveClass("ring sweep");
  expect(await ring.locator(".arc").evaluate((arc) => getComputedStyle(arc).animationName)).toBe("arcSweep");
  await expect(ring).toHaveClass("ring still");
  await expect(ring.locator(".num")).toHaveText(/^[1-9]\d*$/);
  await page.evaluate(() => window.scrollTo(0, 0));
  await ring.scrollIntoViewIfNeeded();
  await expect(ring).toHaveClass("ring still");
});

test("an uploaded resume is scored, and Jobs opens, only once Find my matches is clicked", async ({ page }) => {
  await newUser(page);
  let confirms = 0;
  page.on("request", (request) => request.url().endsWith("/api/profile/confirm") && confirms++);
  for (const upload of [1, 2]) {
    await page.goto("/#profile");
    await chooseFile(page).setInputFiles(await pdfOf(page, `${RESUME} ${Date.now()}`));
    await expect(actions(page)).toContainText("Looks right?", { timeout: 60_000 });
    await page.waitForTimeout(3_000);
    await expect(page).toHaveURL(/#profile$/);
    expect(confirms).toBe(upload - 1);
    await actions(page).locator("button", { hasText: "Find my matches" }).click();
    await expect(page).toHaveURL(/#jobs$/);
    await expect(tabOf(page, "yours")).toHaveAttribute("data-selected", "true");
    expect(confirms).toBe(upload);
    await expect(page.locator("article.job .tile .num").first()).toHaveText(/^\d+$/, { timeout: 120_000 });
  }
});

const noMatches = { matches: [], nextCursor: null, counts: { yours: 0, more: 0, applied: 0 } };

test("matches that are ready but fail to load once are asked for again, never called no matches", async ({ page }) => {
  await matchedUser(page);
  let ready = false;
  let failed = false;
  await page.route("**/api/jobs/loading", (route) => route.fulfill({ json: { loading: !ready } }));
  await page.route(/\/api\/jobs\/yours/, (route) => {
    if (!ready) return route.fulfill({ json: noMatches });
    if (failed) return route.fallback();
    failed = true;
    return route.fulfill({ status: 503, json: { error: "Something went wrong. Please try again." } });
  });
  await page.goto("/");
  await expect(page.locator('.scan[data-state="busy"]')).toBeVisible();
  ready = true;
  await expect(card(page)).toBeVisible();
  expect(failed).toBe(true);
});

test("a page opened while matches are being found still shows them when its first question fails", async ({ page }) => {
  await matchedUser(page);
  let asked = 0;
  await page.route("**/api/jobs/loading", (route) =>
    ++asked === 1 ? route.fulfill({ status: 503, json: { error: "x" } }) : route.fulfill({ json: { loading: asked < 4 } }),
  );
  await page.route(/\/api\/jobs\/yours/, (route) => (asked < 4 ? route.fulfill({ json: noMatches }) : route.fallback()));
  await page.goto("/");
  await expect(card(page)).toBeVisible();
});

test("looking at another tab as the matches arrive doesn't leave Yours saying there are none", async ({ page }) => {
  await matchedUser(page);
  let ready = false;
  await page.route("**/api/jobs/loading", (route) => route.fulfill({ json: { loading: !ready } }));
  await page.route(/\/api\/jobs\/yours/, async (route) => {
    if (!ready) return route.fulfill({ json: noMatches });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return route.fallback();
  });
  await page.goto("/");
  await expect(page.locator('.scan[data-state="busy"]')).toBeVisible();
  ready = true;
  await page.waitForRequest(/\/api\/jobs\/yours/);
  await tabOf(page, "more").click();
  await expect(page.locator('.scan[data-state="busy"]')).toHaveCount(0);
  await tabOf(page, "yours").click();
  await expect(page.locator(".skel, .list .notice, article.job").first()).toBeVisible();
  expect(await page.locator(".list").innerText()).not.toContain("No strong matches yet");
  await expect(card(page)).toBeVisible();
});

test("the old matches give way to placeholders in Yours until the rescore finishes", async ({ page }) => {
  await matchedUser(page);
  let loading = false;
  await page.route("**/api/jobs/loading", (route) => route.fulfill({ json: { loading } }));
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  await page.locator("#avatar").click();
  await menuItem(page, "Your profile").click();
  await removeChip(page, "Leading Hand Electrician").click();
  loading = true;
  await actions(page).locator("button", { hasText: "Save and rescore" }).click();
  await expect(page).toHaveURL(/#jobs$/);
  await expect(page.locator(".list .skel").first()).toBeVisible();
  await expect(page.locator("article.job")).toHaveCount(0);
  await tabOf(page, "more").click();
  await expect(card(page)).toBeVisible();
  await tabOf(page, "yours").click();
  await expect(page.locator("article.job")).toHaveCount(0);
  loading = false;
  await expect(card(page)).toBeVisible();
  await expect(page.locator(".list .skel")).toHaveCount(0);
});

test("matches shown after a rescore still count as seen", async ({ page }) => {
  await matchedUser(page);
  let loading = true;
  await page.route("**/api/jobs/loading", (route) => route.fulfill({ json: { loading } }));
  await page.goto("/");
  await expect(page.locator('.scan[data-state="busy"]')).toBeVisible();
  await expect(page.locator("article.job")).toHaveCount(0);
  const seen = page.waitForRequest("**/api/jobs/seen");
  loading = false;
  await expect(card(page)).toBeVisible();
  await seen;
});

test("holding Enter on Save and rescore saves once", async ({ page }) => {
  await matchedUser(page);
  let saves = 0;
  await page.route("**/api/profile/confirm", async (route) => {
    saves++;
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.fulfill({ status: 202 });
  });
  await page.goto("/#profile");
  await page.locator("#c-phone").fill("0400 000 000");
  await expect(actions(page)).toBeVisible();
  await page.evaluate(() => {
    const press = setInterval(() => document.querySelector<HTMLElement>(".fbar .choose")?.click(), 5);
    setTimeout(() => clearInterval(press), 2000);
  });
  await expect(card(page)).toBeVisible();
  await page.waitForTimeout(2000);
  expect(saves).toBe(1);
});

test("a tab clicked after the session ran out renews it first", async ({ page }) => {
  await matchedUser(page);
  await page.addInitScript(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + ((window as unknown as { ahead?: number }).ahead ?? 0);
  });
  let renewed = false;
  page.on("request", (request) => (renewed ||= /\/auth\/v1\/token/.test(request.url())));
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  await page.route(/\/api\/jobs\/more/, (route) =>
    renewed ? route.fallback() : route.fulfill({ status: 401, json: { error: "Sign in to continue." } }),
  );
  await page.evaluate(() => ((window as unknown as { ahead: number }).ahead = 2 * 60 * 60 * 1000));
  await tabOf(page, "more").click();
  await expect(card(page)).toBeVisible();
  await expect(page.getByText("Sign in to continue.")).toHaveCount(0);
  expect(renewed).toBe(true);
});

test("Sign out signs out this device even when the sign-in service is slow", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await expect(card(page)).toBeVisible();
  await page.route("**/auth/v1/logout**", () => {}); // never answered
  await page.locator("#avatar").click();
  await menuItem(page, "Sign out").click();
  await expect(page.locator("#cta")).toBeVisible({ timeout: 8000 });
  expect(await page.evaluate(() => Object.keys(localStorage).some((key) => /^sb-.+-auth-token$/.test(key)))).toBe(false);
});

test("logging in while an earlier resume is still being read waits for it", async ({ page }) => {
  await newUser(page);
  await page.addInitScript(() => sessionStorage.getItem("signInReturn") ?? sessionStorage.setItem("signInReturn", '{"kind":"login"}'));
  await page.route(/\/api\/resume$/, (route) => route.fulfill({ json: { status: "parsing", profile: null } }));
  await page.goto("/#profile");
  await expect(page.locator(".modal h2", { hasText: "Reading your resume" })).toBeVisible();
});
