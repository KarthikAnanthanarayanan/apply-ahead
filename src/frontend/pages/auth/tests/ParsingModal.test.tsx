import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ParsingModal } from "../components/ParsingModal";

const HYPE_MS = 3250;
const STEP_MS = 3250;

afterEach(() => vi.useRealTimers());

const hype = (container: HTMLElement) => container.querySelector(".hype")!;

describe("ParsingModal", () => {
  it("rotates the motivating lines above the steps, one at a time, for as long as it's open", () => {
    vi.useFakeTimers();
    const { container } = render(<ParsingModal />);
    const lines = [
      "This is LinkedIn on steroids.",
      "Finding the best jobs you’d never have seen.",
      "Pulled from startups, big companies and everyone in between.",
    ];
    expect(hype(container).nextElementSibling?.className).toBe("progress");
    expect(hype(container).querySelectorAll(".hype-t")).toHaveLength(1);
    expect(hype(container).textContent).toBe(lines[0]);
    const first = hype(container).querySelector(".hype-t");
    act(() => vi.advanceTimersByTime(HYPE_MS));
    expect(hype(container).textContent).toBe(lines[1]);
    expect(hype(container).querySelector(".hype-t")).not.toBe(first);
    act(() => vi.advanceTimersByTime(HYPE_MS));
    expect(hype(container).textContent).toBe(lines[2]);
    act(() => vi.advanceTimersByTime(HYPE_MS));
    expect(hype(container).textContent).toBe(lines[0]);
  });

  it("lists the steps, ticking each one off after the same time, the last one too", () => {
    vi.useFakeTimers();
    const { container } = render(<ParsingModal />);
    const progress = () => container.querySelector<HTMLElement>(".progress span")?.style.transform;
    const step = () => container.querySelector(".msteps .cur")?.textContent;
    expect(step()).toBe("Reading every line of your resume");
    expect(progress()).toBe("scaleX(0.200)");
    act(() => vi.advanceTimersByTime(STEP_MS));
    expect(step()).toBe("Finding what you’ve built");
    expect(container.querySelectorAll(".msteps .done")).toHaveLength(1);
    expect(progress()).toBe("scaleX(0.400)");
    act(() => vi.advanceTimersByTime(STEP_MS * 2));
    expect(step()).toBe("Finding the roles you’d win");
    expect(progress()).toBe("scaleX(0.800)");
    act(() => vi.advanceTimersByTime(STEP_MS));
    expect(container.querySelectorAll(".msteps .done")).toHaveLength(4);
    expect(progress()).toBe("scaleX(1.000)");
    act(() => vi.advanceTimersByTime(STEP_MS * 10));
    expect(container.querySelectorAll(".msteps .done")).toHaveLength(4);
    expect(progress()).toBe("scaleX(1.000)");
  });
});
