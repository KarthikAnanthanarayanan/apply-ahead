import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorMessage } from "../../../api/client";
import { initialsOf } from "../helpers/filters";
import { viewFromHash, watchAway } from "../helpers/page";
import { absoluteTags, robotsTxt, sitemapXml, siteUrlFrom } from "../helpers/siteFiles";

describe("errorMessage", () => {
  it("turns anything thrown into a message", () => {
    expect(errorMessage(new Error("Nope"))).toBe("Nope");
    expect(errorMessage("odd")).toBe("Something went wrong. Please try again.");
  });
});

describe("format", () => {
  it("takes up to two initials, or the fallback", () => {
    expect(initialsOf("jack o'brien smith", "Me")).toBe("JO");
    expect(initialsOf("  ", "Me")).toBe("Me");
    expect(initialsOf(null, "You")).toBe("You");
  });
});

describe("viewFromHash", () => {
  it("reads each page and falls back to Jobs", () => {
    expect(viewFromHash("#how")).toBe("how");
    expect(viewFromHash("#profile")).toBe("profile");
    expect(viewFromHash("#privacy")).toBe("privacy");
    expect(viewFromHash("")).toBe("jobs");
    expect(viewFromHash("#nowhere")).toBe("jobs");
  });
});

describe("watchAway", () => {
  const MINUTE = 60_000;
  let hidden = false;
  let stop = () => {};

  function show(shown: boolean) {
    hidden = !shown;
    document.dispatchEvent(new Event("visibilitychange"));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("runs once when the tab is shown again after more than 30 minutes", () => {
    const run = vi.fn(async () => {});
    stop = watchAway(run);
    show(false);
    vi.advanceTimersByTime(31 * MINUTE);
    expect(run).not.toHaveBeenCalled();
    show(true);
    vi.advanceTimersByTime(5 * MINUTE);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("doesn't run after a short switch of tabs, or while the tab stays on screen", () => {
    const run = vi.fn(async () => {});
    stop = watchAway(run);
    vi.advanceTimersByTime(120 * MINUTE);
    show(false);
    vi.advanceTimersByTime(20 * MINUTE);
    show(true);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs after the laptop slept with the tab on screen, which no event tells the page", () => {
    const run = vi.fn(async () => {});
    stop = watchAway(run);
    vi.setSystemTime(Date.now() + 8 * 60 * MINUTE);
    vi.advanceTimersByTime(MINUTE);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("tries again a minute after a run that failed", async () => {
    const run = vi.fn(async () => {}).mockRejectedValueOnce(new Error("offline"));
    stop = watchAway(run);
    show(false);
    vi.advanceTimersByTime(31 * MINUTE);
    show(true);
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("site files", () => {
  it("reads the site's origin and rejects anything else", () => {
    expect(siteUrlFrom(undefined)).toBeNull();
    expect(siteUrlFrom(" https://applyahead.example/ ")).toBe("https://applyahead.example");
    expect(() => siteUrlFrom("https://applyahead.example/app")).toThrow(/VITE_SITE_URL/);
  });

  it("points robots.txt at the sitemap once the site's address is known", () => {
    expect(robotsTxt(null)).toBe("User-agent: *\nAllow: /\n");
    expect(robotsTxt("https://applyahead.example")).toContain("Sitemap: https://applyahead.example/sitemap.xml");
  });

  it("lists the feed in the sitemap", () => {
    expect(sitemapXml("https://applyahead.example")).toContain("<loc>https://applyahead.example/</loc>");
  });

  it("gives link previews an absolute image and canonical address", () => {
    expect(absoluteTags(null)).toBe("");
    const tags = absoluteTags("https://applyahead.example");
    expect(tags).toContain('<meta property="og:image" content="https://applyahead.example/og-image.png" />');
    expect(tags).toContain('<link rel="canonical" href="https://applyahead.example/" />');
  });
});
