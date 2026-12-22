import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ModalBox, SignInModal } from "../components/SignInModal";

function renderSignIn(busy = false, error = "", fromLogin = false) {
  const onGoogle = vi.fn();
  const { container } = render(<SignInModal busy={busy} error={error} fromLogin={fromLogin} onGoogle={onGoogle} onClose={() => {}} />);
  return { onGoogle, container };
}

describe("ModalBox", () => {
  it("isn't closed by the second tap of a double tap that opened it, only by a later one outside", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const onClose = vi.fn();
    const { container } = render(
      <ModalBox kind="signin" closing={false} onClose={onClose}>
        Log in
      </ModalBox>,
    );
    vi.advanceTimersByTime(300);
    fireEvent.click(container.querySelector(".modal")!);
    expect(onClose).not.toHaveBeenCalled();
    vi.advanceTimersByTime(700);
    fireEvent.click(container.querySelector(".modal")!);
    expect(onClose).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});

describe("SignInModal", () => {
  it("offers only Google, and nothing to type", async () => {
    const { onGoogle, container } = renderSignIn();
    await userEvent.click(screen.getByText("Continue with Google"));
    expect(onGoogle).toHaveBeenCalledOnce();
    expect(screen.getAllByText(/^Continue with/)).toHaveLength(1);
    expect(container.querySelector("input, textarea")).toBeNull();
  });

  it("is Log in when opened from the header", () => {
    const { container } = renderSignIn(false, "", true);
    expect(screen.getByText("Log in")).toBeInTheDocument();
    expect(container.querySelector(".ibtn")).toBeInTheDocument();
  });

  it("asks someone saving a profile to sign in to save it", () => {
    renderSignIn();
    expect(screen.getByText("Sign in to save your profile")).toBeInTheDocument();
  });

  it("says where it's going and ignores more clicks while on its way", async () => {
    const { onGoogle } = renderSignIn(true);
    expect(screen.getByText("Taking you to Google…")).toBeInTheDocument();
    await userEvent.click(screen.getByText("Continue with Google"));
    expect(onGoogle).not.toHaveBeenCalled();
    expect(screen.getByText("Continue with Google")).toHaveAttribute("data-busy", "true");
  });

  it("shows what went wrong last time, with the button there to try again", () => {
    renderSignIn(false, "Sign-in was cancelled. Continue with Google to try again.");
    expect(screen.getByText(/^Sign-in was cancelled\./)).toBeInTheDocument();
    expect(screen.getByText("Continue with Google")).not.toHaveAttribute("data-busy");
  });
});
