import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

describe("signing out without a profile", () => {
  it("hides their applied job until the same user signs back in", async () => {
    const signedIn = { access_token: "token", user: { id: "user-1", user_metadata: {} } };
    let session: typeof signedIn | null = signedIn;
    let changed = (_event: string, _session: typeof signedIn | null) => {};
    const auth = {
      onAuthStateChange: (run: typeof changed) => {
        changed = run;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      getSession: async () => ({ data: { session }, error: null }),
      signOut: async () => {
        session = null;
        changed("SIGNED_OUT", null);
        return { error: null };
      },
    };
    vi.doMock("@supabase/supabase-js", () => ({ createClient: () => ({ auth }) }));
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/profile")) return Response.json({ profile: null, matches: 0 });
      if (url.endsWith("/resume")) return Response.json({ error: "No resume" }, { status: 404 });
      if (url.endsWith("/stats")) return Response.json({ jobs: 1, employers: 1 });
      return Response.json({ jobs: [], nextCursor: null, total: 1 });
    });
    const observer = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    vi.stubGlobal("ResizeObserver", observer);
    vi.stubGlobal("IntersectionObserver", observer);
    vi.stubGlobal("scrollTo", () => {});
    Element.prototype.animate = vi.fn();
    localStorage.setItem("sb-local-auth-token", "{}");
    const job = { jobId: "1", title: "Electrician", company: "Acme", postedAt: "2027-12-01" };
    localStorage.setItem("applyahead:clicked", JSON.stringify([{ job, at: "2027-12-01", by: "user-1" }]));
    document.body.innerHTML = '<div id="root"></div>';
    const applied = () => document.querySelector<HTMLElement>('[data-tab="applied"]')!;

    await act(() => import("../../../App"));
    await waitFor(() => expect(applied()).toHaveTextContent(/^Applied1$/));
    fireEvent.click(applied());
    expect(await screen.findByText("Electrician")).toBeInTheDocument();

    fireEvent.click(document.querySelector("#avatar")!);
    fireEvent.click(screen.getByText("Sign out"));
    expect(await screen.findByText("Signed out.")).toBeInTheDocument();
    expect(await screen.findByText("first yes")).toBeInTheDocument();
    expect(screen.queryByText("Electrician")).toBeNull();
    expect(applied()).toHaveTextContent(/^Applied$/);

    session = signedIn;
    act(() => changed("SIGNED_IN", session));
    expect(await screen.findByText("Electrician")).toBeInTheDocument();
    expect(applied()).toHaveTextContent(/^Applied1$/);

    localStorage.clear();
    vi.doUnmock("@supabase/supabase-js");
    vi.unstubAllGlobals();
  });
});
