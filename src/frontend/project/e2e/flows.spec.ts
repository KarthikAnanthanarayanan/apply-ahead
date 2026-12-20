import { expect, type Page } from "@playwright/test";
import { callApi, confirmProfile, createUser, deleteUser, sessionFor, storeSession, tabCount, test } from "./session";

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

const card = (page: Page) => page.locator("article.job").first();
const tabNamed = (page: Page, name: string) => page.getByRole("tab", { name: new RegExp(`^${name}`) });

// Loading and reloading.

test("a signed-in user never sees the visitor's page while their account loads, on any screen", async ({ page }) => {
  await matchedUser(page);
  await page.route(/\/api\/(profile|resume)$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.fallback();
  });
  await page.addInitScript(() => {
    const seen = ((window as unknown as { seen: string[] }).seen = [] as string[]);
    const wrong = ["Straight from Aus", "Less saturated", "See which jobs are yours", "upload away", "See score", "Finish your profile"];
    const note = () => {
      for (const text of wrong) if (document.body?.innerText.includes(text) && !seen.includes(text)) seen.push(text);
      if (document.querySelector("#cta") && !seen.includes("Profile button")) seen.push("Profile button");
      requestAnimationFrame(note);
    };
    note();
  });
  for (const [address, shown] of [
    ["/#jobs", page.getByRole("img", { name: /Match score/ }).first()],
    ["/#profile", page.getByRole("heading", { name: "Contact" })],
    ["/#how", page.getByText("shortlisted for you")],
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
    await expect(page.getByRole("alert")).toHaveText("We couldn’t reach ApplyAhead. Check your connection and try again.");
    await expect(page.getByRole("button", { name: /Account menu/ })).toBeVisible();
    await expect(page.getByText("Add your profile")).toHaveCount(0);
    await expect(page.getByText("Choose your resume")).toHaveCount(0);
  }
  await page.unrouteAll();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Contact" })).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Jobs" }).click();
  await expect(card(page)).toBeVisible();
  await expect(tabNamed(page, "Yours")).toHaveAttribute("aria-selected", "true");
});

const searchBox = (page: Page) => page.getByRole("searchbox", { name: /Search by role or company/ });

async function searchAndFilter(page: Page) {
  await expect(card(page)).toBeVisible();
  await searchBox(page).fill("electrician");
  await searchBox(page).press("Enter");
  await page.getByRole("button", { name: /^Filters/ }).click();
  await page.getByRole("group", { name: "Job type" }).getByRole("button", { name: "Full-time" }).click();
  await page.getByRole("button", { name: /^Filters/ }).click();
}

async function expectSearchAndFilter(page: Page) {
  await expect(searchBox(page)).toHaveValue("electrician");
  await expect(page.getByRole("button", { name: "Filters, 1 on" })).toBeVisible();
}

test("a refresh keeps a visitor's tab, search and filters", async ({ page }) => {
  await page.goto("/");
  await searchAndFilter(page);
  await tabNamed(page, "Applied").click();
  await page.reload();
  await expect(tabNamed(page, "Applied")).toHaveAttribute("aria-selected", "true");
  await expectSearchAndFilter(page);
  await tabNamed(page, "More roles").click();
  await page.reload();
  await expect(tabNamed(page, "More roles")).toHaveAttribute("aria-selected", "true");
  await expectSearchAndFilter(page);
  await expect(card(page).locator("h3")).toContainText(/electrician/i);
  await expect(card(page)).toContainText("Full-time");
});

test("a refresh keeps a signed-in user's tab, search, filters and the Tailor dialog they had open", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await searchAndFilter(page);
  for (const name of ["Applied", "More roles", "Yours"]) {
    await tabNamed(page, name).click();
    await page.reload();
    await expect(tabNamed(page, name)).toHaveAttribute("aria-selected", "true");
    await expectSearchAndFilter(page);
  }
  await card(page)
    .getByRole("button", { name: /^Tailor your resume for/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Tailor your resume" });
  await expect(dialog).toBeVisible();
  await page.reload();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(card(page)).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

// Switching tabs, pages and windows.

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
  await tabNamed(page, "More roles").focus();
  await page.evaluate(() => window.scrollTo(0, 1500));
  const was = await scrollY(page);
  await slowLists(page, 3000);
  await page.evaluate(() => document.querySelector<HTMLElement>('[data-tab="more"]')!.click());
  await expect(page.getByRole("tabpanel")).toHaveAttribute("aria-busy", "true");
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
  await expect(page.getByRole("heading", { name: "How we shortlist jobs" })).toBeVisible();
  expect(await scrollY(page)).toBe(0);
  await page.goBack();
  await expect(cards(page)).toHaveCount(loaded);
  await expect.poll(() => scrollY(page)).toBe(was);
});

test("coming back after a long time refreshes the list in place: no jump, nothing closed, no loading screen", async ({ page }) => {
  await page.clock.install();
  await matchedUser(page);
  await page.goto("/");
  await searchAndFilter(page);
  await page.getByRole("button", { name: "Filters, 1 on" }).click();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await searchBox(page).fill("");
  await loadSecondPage(page);
  const loaded = await cards(page).count();
  await card(page)
    .getByRole("button", { name: /^Tailor your resume for/ })
    .evaluate((button: HTMLElement) => button.click());
  const dialog = page.getByRole("dialog", { name: "Tailor your resume" });
  await expect(dialog).toBeVisible();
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
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("button", { name: /Account menu/ })).toBeVisible();
});

test("a tab clicked while the account loads stays the one shown, and after a refresh", async ({ page }) => {
  await matchedUser(page);
  await page.route(/\/api\/(profile|resume)$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fallback();
  });
  await page.goto("/");
  await tabNamed(page, "Applied").click();
  await expect(page.getByRole("heading", { name: "Nothing applied to yet" })).toBeVisible();
  await expect(tabNamed(page, "Applied")).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await tabNamed(page, "More roles").click();
  await page.reload();
  await expect(card(page)).toBeVisible();
  await expect(tabNamed(page, "More roles")).toHaveAttribute("aria-selected", "true");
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
  for (const name of ["More roles", "Applied", "Yours", "More roles", "Yours", "Applied"]) await tabNamed(page, name).click();
  await expect(cards(page)).toHaveCount(2);
  await page.waitForTimeout(3000);
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).first()).toContainText(/Applied \d/);
  expect(await tabCount(page, "clicked")).toBe(2);
});

test("a list on its way when a job is applied to doesn't bring the job back, or count it twice", async ({ page }) => {
  await matchedUser(page);
  await page.goto("/");
  await searchAndFilter(page);
  const before = await tabCount(page, "yours");
  await tabNamed(page, "Applied").click();
  await expect(page.getByRole("heading", { name: /Nothing matches/ })).toBeVisible();
  await page.route(/\/api\/jobs\/yours\?/, async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fulfill({ response });
  });
  const asked = page.waitForRequest(/\/api\/jobs\/yours\?/);
  await tabNamed(page, "Yours").click();
  await asked;
  const jobId = (await card(page).getAttribute("data-id"))!;
  const opened = page.context().waitForEvent("page");
  await card(page)
    .getByRole("link", { name: /^Apply/ })
    .click();
  await (await opened).close();
  await page.bringToFront();
  await expect(page.locator(`article.job[data-id="${jobId}"]`)).toHaveCount(0);
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(400);
    await expect(page.locator(`article.job[data-id="${jobId}"]`)).toHaveCount(0, { timeout: 1 });
  }
  expect(await tabCount(page, "yours")).toBe(before - 1);
  expect(await tabCount(page, "clicked")).toBe(1);
});
