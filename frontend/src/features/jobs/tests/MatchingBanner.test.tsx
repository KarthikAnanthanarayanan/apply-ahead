import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MatchingBanner } from "../MatchingBanner";

describe("MatchingBanner", () => {
  it("shows nothing when no run is going or just finished", () => {
    const { container } = render(<MatchingBanner run={{ running: false, finished: null }} />);
    expect(container.innerHTML).toBe("");
  });

  it("says the matches are being scored while the run goes", () => {
    const { container } = render(<MatchingBanner run={{ running: true, finished: null }} />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("busy");
    expect(container.querySelector(".scan-msg")?.textContent).toBe("Matching you to jobs");
    expect(screen.getByRole("status").textContent).toBe("Matching you to jobs");
  });

  it("turns green with the jobs in Yours when the run finishes, in the same status region", () => {
    const { container, rerender } = render(<MatchingBanner run={{ running: true, finished: null }} />);
    const status = screen.getByRole("status");
    rerender(<MatchingBanner run={{ running: false, finished: 6 }} />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("done");
    expect(container.querySelector(".scan-num")?.textContent).toBe("6 in Yours");
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Your shortlist is ready, best match first. 6 in Yours.");
  });

  it("says to widen the roles when nothing made Yours", () => {
    render(<MatchingBanner run={{ running: false, finished: 0 }} />);
    expect(screen.getByRole("status").textContent).toBe("Matching finished. Widen the roles on your profile to see more matches.");
  });
});
