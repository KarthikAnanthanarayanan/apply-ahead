import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchAway } from "../../../lib/away";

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

describe("watchAway", () => {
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
