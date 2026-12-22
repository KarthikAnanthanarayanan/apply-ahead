import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { headlineLines, TypingHeadline } from "../components/TypingHeadline";

describe("TypingHeadline", () => {
  const LINES = ["Every Australian job", "Every Australian internship"];

  afterEach(() => {
    vi.useRealTimers();
  });

  const text = (container: HTMLElement) => container.querySelector(".tw-text")?.textContent ?? "";
  const heading = (container: HTMLElement) => container.querySelector("h1")!;
  const wait = (ms: number) => {
    for (let at = 0; at < ms; at += 10) act(() => void vi.advanceTimersByTime(10));
  };

  it("types the first line, busy while it types", () => {
    vi.useFakeTimers();
    const { container } = render(<TypingHeadline className="title" lines={LINES} state="names" settle />);
    wait(200);
    expect(text(container).length).toBeGreaterThan(0);
    expect(LINES[0]!.startsWith(text(container))).toBe(true);
    expect(heading(container).classList.contains("tw-busy")).toBe(true);
  });

  it("deletes only back to what the next line shares, then types the rest", () => {
    vi.useFakeTimers();
    const { container } = render(<TypingHeadline className="title" lines={LINES} state="shared" settle />);
    wait(1500);
    expect(text(container)).toBe("Every Australian job");
    let shortest = text(container);
    for (let ms = 0; ms < 6000 && text(container) !== LINES[1]; ms += 10) {
      act(() => void vi.advanceTimersByTime(10));
      if (text(container).length < shortest.length) shortest = text(container);
    }
    expect(shortest).toBe("Every Australian ");
    expect(text(container)).toBe(LINES[1]);
  });

  it("settles on the last line with no caret, and doesn't play the same state again", () => {
    vi.useFakeTimers();
    const first = render(<TypingHeadline className="title" lines={LINES} state="settles" settle />);
    wait(8000);
    expect(text(first.container)).toBe(LINES[1]);
    expect(heading(first.container).classList.contains("tw-done")).toBe(true);
    first.unmount();
    const again = render(<TypingHeadline className="title" lines={LINES} state="settles" settle />);
    expect(text(again.container)).toBe(LINES[1]);
    expect(heading(again.container).classList.contains("tw-done")).toBe(true);
  });

  it("keeps going round while it isn't settling", () => {
    vi.useFakeTimers();
    const { container } = render(<TypingHeadline className="title" lines={["One", "Two"]} state="loops" settle={false} />);
    const seen = new Set<string>();
    for (let ms = 0; ms < 12000; ms += 20) {
      act(() => void vi.advanceTimersByTime(20));
      seen.add(text(container));
    }
    expect(seen.has("One") && seen.has("Two")).toBe(true);
    expect(heading(container).classList.contains("tw-done")).toBe(false);
  });

  it("starts again from the new state's first line", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<TypingHeadline className="title" lines={["Old line"]} state="old" settle />);
    wait(2000);
    rerender(<TypingHeadline className="title" lines={["New line", "Last"]} state="new" settle />);
    let shortest = text(container);
    for (let ms = 0; ms < 3000 && text(container) !== "New line"; ms += 10) {
      act(() => void vi.advanceTimersByTime(10));
      if (text(container).length < shortest.length) shortest = text(container);
    }
    expect(shortest).toBe("");
    expect(text(container)).toBe("New line");
  });

  it("shows a changed line when it next comes round, without starting again", () => {
    vi.useFakeTimers();
    const lines = (count: number) => [`Reading ${count} jobs`, "Matching"];
    const { container, rerender } = render(<TypingHeadline className="title" lines={lines(10)} state="count" settle={false} />);
    wait(800);
    expect(text(container)).toBe("Reading 10 jobs");
    rerender(<TypingHeadline className="title" lines={lines(20)} state="count" settle={false} />);
    wait(500);
    expect(text(container)).toBe("Reading 10 jobs");
    const seen = new Set<string>();
    for (let ms = 0; ms < 6000; ms += 10) {
      act(() => void vi.advanceTimersByTime(10));
      seen.add(text(container));
    }
    expect(seen.has("Matching") && seen.has("Reading 20 jobs")).toBe(true);
  });
});

describe("headlineLines", () => {
  const base = { ready: true, matching: false, totalJobs: 12486 };

  it("gives a visitor four lines that end on their next role", () => {
    expect(headlineLines({ ...base, ready: false })).toEqual([
      "Straight from Aus employers",
      "The best side of the job market",
      "Shortlisted for you",
      "Your next role starts here",
    ]);
  });

  it("counts the open jobs while matching", () => {
    expect(headlineLines({ ...base, matching: true })).toEqual([
      "Reading 12,486 jobs for you",
      "Matching each one to your profile",
      "Putting your best fits first",
      "Finding your first matches",
    ]);
    expect(headlineLines({ ...base, matching: true, totalJobs: null })[0]).toBe("Reading every open job for you");
  });

  it("starts and ends on the shortlist being ready once matching is done", () => {
    expect(headlineLines(base)).toEqual([
      "Your shortlist is ready",
      "Every Australian job",
      "Every Australian internship",
      "Jobs shortlisted for you",
      "Your shortlist is ready",
    ]);
  });
});
