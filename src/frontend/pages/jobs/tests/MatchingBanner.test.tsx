import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MatchingBanner } from "../components/MatchingBanner";

describe("MatchingBanner", () => {
  it("shows nothing when the matches are ready", () => {
    const { container } = render(<MatchingBanner loading={false} />);
    expect(container.innerHTML).toBe("");
  });

  it("says the matches are being prepared, with no button", () => {
    const { container } = render(<MatchingBanner loading />);
    expect(container.querySelector(".scan")?.getAttribute("data-state")).toBe("busy");
    expect(container.querySelector(".scan-msg")?.textContent).toBe("Loading your matches");
    expect(container.querySelector("button")).toBeNull();
  });

  it("goes as soon as loading ends", () => {
    const { container, rerender } = render(<MatchingBanner loading />);
    rerender(<MatchingBanner loading={false} />);
    expect(container.innerHTML).toBe("");
  });
});
