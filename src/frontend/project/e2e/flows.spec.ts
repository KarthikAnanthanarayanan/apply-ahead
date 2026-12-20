import { expect, type Page } from "@playwright/test";
import { confirmProfile, createUser, deleteUser, sessionFor, storeSession, test } from "./session";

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
