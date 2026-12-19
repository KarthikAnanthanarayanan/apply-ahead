import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MatchingBanner } from "../MatchingBanner";

const run = { running: false, failed: false };

describe("MatchingBanner", () => {
  it("shows nothing when the matches are ready", () => {
    const { container } = render(<MatchingBanner run={run} yours={null} />);
    expect(container.innerHTML).toBe("");
  });

  it("says the matches are being prepared, with no button", () => {
    const { container } = render(<MatchingBanner run={{ ...run, running: true }} yours={null} />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("busy");
    expect(container.querySelector(".scan-msg")?.textContent).toBe("Preparing your matches");
    expect(screen.getByRole("status").textContent).toBe("Preparing your matches");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says preparing them failed, in the same status region, with no button", () => {
    const { container, rerender } = render(<MatchingBanner run={{ ...run, running: true }} yours={null} />);
    const status = screen.getByRole("status");
    rerender(<MatchingBanner run={{ ...run, failed: true }} yours={null} />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("failed");
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("We couldn’t prepare your matches. Your profile is saved.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says the shortlist is ready once preparing ends, with how many are in Yours, for five seconds", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<MatchingBanner run={{ ...run, running: true }} yours={null} />);
    rerender(<MatchingBanner run={run} yours={12} />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("done");
    expect(screen.getByRole("status").textContent).toBe("Your shortlist is ready, best match first12 in Yours");
    act(() => vi.advanceTimersByTime(5000));
    expect(container.innerHTML).toBe("");
    vi.useRealTimers();
  });
});
