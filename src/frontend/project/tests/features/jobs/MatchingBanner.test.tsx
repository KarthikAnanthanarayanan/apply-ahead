import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MatchingBanner } from "../../../../features/jobs/MatchingBanner";

describe("MatchingBanner", () => {
  it("shows nothing when the matches are ready", () => {
    const { container } = render(<MatchingBanner loading={false} yours={null} />);
    expect(container.innerHTML).toBe("");
  });

  it("says the matches are being prepared, with no button", () => {
    const { container } = render(<MatchingBanner loading yours={null} />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("busy");
    expect(container.querySelector(".scan-msg")?.textContent).toBe("Loading your matches");
    expect(screen.getByRole("status").textContent).toBe("Loading your matches");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("just goes once preparing ends with nothing in Yours", () => {
    const { container, rerender } = render(<MatchingBanner loading yours={0} />);
    rerender(<MatchingBanner loading={false} yours={0} />);
    expect(container.innerHTML).toBe("");
  });

  it("says the shortlist is ready once preparing ends, with how many are in Yours, for five seconds", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<MatchingBanner loading yours={null} />);
    rerender(<MatchingBanner loading={false} yours={12} />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("done");
    expect(screen.getByRole("status").textContent).toBe("Your shortlist is ready, best match first12 in Yours");
    act(() => vi.advanceTimersByTime(5000));
    expect(container.innerHTML).toBe("");
    vi.useRealTimers();
  });
});
