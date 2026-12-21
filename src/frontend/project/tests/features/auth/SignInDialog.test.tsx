import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SignInDialog } from "../../../../features/auth/SignInDialog";

function renderSignIn(busy = false, error = "", fromLogin = false) {
  const onGoogle = vi.fn();
  render(<SignInDialog busy={busy} error={error} fromLogin={fromLogin} onGoogle={onGoogle} onClose={() => {}} />);
  return onGoogle;
}

describe("SignInDialog", () => {
  it("offers only Google, and nothing to type", async () => {
    const onGoogle = renderSignIn();
    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(onGoogle).toHaveBeenCalledOnce();
    expect(screen.getAllByRole("button", { name: /^Continue with/ })).toHaveLength(1);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("is Log in when opened from the header", () => {
    renderSignIn(false, "", true);
    expect(screen.getByRole("heading", { name: "Log in" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("asks someone saving a profile to sign in to save it", () => {
    renderSignIn();
    expect(screen.getByRole("heading", { name: "Sign in to save your profile" })).toBeInTheDocument();
  });

  it("says where it's going and ignores more clicks while on its way", async () => {
    const onGoogle = renderSignIn(true);
    expect(screen.getByRole("status")).toHaveTextContent("Taking you to Google…");
    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(onGoogle).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toHaveAttribute("aria-disabled", "true");
  });

  it("shows what went wrong last time, with the button there to try again", () => {
    renderSignIn(false, "Sign-in was cancelled. Continue with Google to try again.");
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-in was cancelled.");
    expect(screen.getByRole("button", { name: "Continue with Google" })).not.toHaveAttribute("aria-disabled");
  });
});
