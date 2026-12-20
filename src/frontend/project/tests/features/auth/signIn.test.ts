import { afterEach, describe, expect, it, vi } from "vitest";
import { callbackProblem, CANCELLED, SIGN_IN_FAILED, NO_EMAIL } from "../../../../features/auth/signIn";

afterEach(() => window.history.replaceState(null, "", "/"));

// The page loading at this address: what lib/auth reads from it.
async function signInCallbackAt(path: string) {
  window.history.replaceState(null, "", path);
  vi.resetModules();
  return (await import("../../../../lib/auth")).signInCallback;
}

describe("signInCallback", () => {
  it("finds nothing on an ordinary page, whatever its fragment", async () => {
    expect(await signInCallbackAt("/#profile")).toEqual({ kind: "none" });
  });

  it("finds Google's code in the query", async () => {
    expect(await signInCallbackAt("/?code=abc#profile")).toEqual({ kind: "code" });
  });

  it("finds an error in the query or the fragment, the query first", async () => {
    expect(await signInCallbackAt("/#error=access_denied&error_description=Nope")).toEqual({
      kind: "error",
      error: "access_denied",
      description: "Nope",
    });
    expect(await signInCallbackAt("/?error=server_error&error_description=A#error=access_denied")).toEqual({
      kind: "error",
      error: "server_error",
      description: "A",
    });
  });
});

const error = (code: string, description = "") => ({ kind: "error" as const, error: code, description });

describe("callbackProblem", () => {
  it("says nothing when the page wasn't a return, or the sign-in worked", () => {
    expect(callbackProblem({ kind: "none" }, false)).toBeNull();
    expect(callbackProblem({ kind: "code" }, true)).toBeNull();
  });

  it("calls a declined sign-in cancelled", () => {
    expect(callbackProblem(error("access_denied"), false)).toBe(CANCELLED);
  });

  it("asks for another account when Google gave no confirmed email address", () => {
    expect(
      callbackProblem(
        error("access_denied", "Unverified email with google. A confirmation email has been sent to your google email"),
        false,
      ),
    ).toBe(NO_EMAIL);
    expect(callbackProblem(error("server_error", "Error getting user email from external provider"), false)).toBe(NO_EMAIL);
  });

  it("says sign-in didn't work for anything else, or a code that never became a session", () => {
    expect(callbackProblem(error("server_error", "Unexpected failure"), false)).toBe(SIGN_IN_FAILED);
    expect(callbackProblem({ kind: "code" }, false)).toBe(SIGN_IN_FAILED);
  });
});
