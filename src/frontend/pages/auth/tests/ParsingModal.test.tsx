import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ParsingModal } from "../components/ParsingModal";

const HYPE_MS = 3250;
const STEP_MS = 650;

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

  it("moves through the steps on its own and stops on the last one", () => {
    vi.useFakeTimers();
    const { container } = render(<ParsingModal />);
    const progress = () => container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow");
    expect(container.querySelectorAll(".msteps li")).toHaveLength(4);
    expect(progress()).toBe("25");
    act(() => vi.advanceTimersByTime(STEP_MS));
    expect(container.querySelector(".msteps li.done")?.textContent).toBe("Reading every line of your resume, done");
    expect(progress()).toBe("50");
    act(() => vi.advanceTimersByTime(STEP_MS * 10));
    expect(container.querySelectorAll(".msteps li.done")).toHaveLength(3);
    expect(container.querySelector(".msteps li.cur")?.textContent).toBe("Finding the roles you’d win, in progress");
    expect(progress()).toBe("100");
  });
});
