import { afterEach, describe, expect, it, vi } from "vitest";
import {
  callbackProblem,
  CANCELLED,
  NO_EMAIL,
  saveSignInReturn,
  searchBeforeSignIn,
  SIGN_IN_FAILED,
  takeSignInReturn,
} from "../helpers/auth";
import { EMPTY_PROFILE } from "../helpers/draft";

afterEach(() => window.history.replaceState(null, "", "/"));

// The page loading at this address: what helpers/auth reads from it.
async function signInCallbackAt(path: string) {
  window.history.replaceState(null, "", path);
  vi.resetModules();
  return (await import("../helpers/auth")).signInCallback;
}

describe("signInCallback", () => {
  it("finds nothing on an ordinary page, whatever its fragment", async () => {
    expect(await signInCallbackAt("/#profile")).toEqual({ kind: "none" });
  });

  it("finds Google's code in the query", async () => {
    expect(await signInCallbackAt("/?code=abc#profile")).toEqual({ kind: "code" });
  });

  it("finds an error in the query, not the fragment", async () => {
    expect(await signInCallbackAt("/?error=access_denied&error_description=Nope")).toEqual({
      kind: "error",
      error: "access_denied",
      description: "Nope",
    });
    expect(await signInCallbackAt("/#error=access_denied&error_description=Nope")).toEqual({ kind: "none" });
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

describe("signInReturn", () => {
  const draft = {
    ...EMPTY_PROFILE,
    wanted_roles: ["Electrician"],
    education: [{ qualification: "", institution: "TAFE NSW", graduation_year: null, completed: true, grade: null }],
  };

  afterEach(() => window.sessionStorage.clear());

  it("gives back the basics with their draft once", async () => {
    await saveSignInReturn({ kind: "basics", draft }, "", {});
    expect(await takeSignInReturn()).toMatchObject({ kind: "basics", draft });
    expect(await takeSignInReturn()).toBeNull();
  });

  it("gives back login when nothing was pending", async () => {
    await saveSignInReturn(null, "", {});
    expect(await takeSignInReturn()).toMatchObject({ kind: "login" });
  });

  it("holds the search and filters until the return is taken", async () => {
    await saveSignInReturn(null, "electrician", { type: ["full_time"] });
    expect(searchBeforeSignIn()).toMatchObject({ words: "electrician", filters: { type: ["full_time"] } });
    await takeSignInReturn();
    expect(searchBeforeSignIn()).toBeNull();
  });

  it("gives back the resume in a browser that only keeps its bytes", async () => {
    const kept = new Map<string, unknown>();
    const answer = (work: () => unknown) => {
      const request = { result: undefined as unknown, error: null as unknown, onsuccess: () => {}, onerror: () => {}, transaction: null };
      setTimeout(() => {
        try {
          request.result = work();
          request.onsuccess();
        } catch (error) {
          request.error = error;
          request.onerror();
        }
      });
      return request;
    };
    const store = {
      get: (key: string) => answer(() => kept.get(key)),
      delete: (key: string) => answer(() => kept.delete(key)),
      put: (value: unknown, key: string) =>
        answer(() => {
          if (value instanceof File) throw new Error("this browser can't keep files");
          kept.set(key, value);
        }),
    };
    vi.stubGlobal("indexedDB", { open: () => answer(() => ({ transaction: () => ({ objectStore: () => store }), close: () => {} })) });
    try {
      await saveSignInReturn({ kind: "file", file: new File(["%PDF words"], "cv.pdf", { type: "application/pdf" }) }, "", {});
      const back = await takeSignInReturn();
      const file = back?.kind === "file" ? back.file : null;
      expect(file).toMatchObject({ name: "cv.pdf", type: "application/pdf", size: 10 });
      expect(await file!.text()).toBe("%PDF words");
      expect(kept.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("still saves the return when the resume can't be kept", async () => {
    // jsdom has no IndexedDB, like a browser that refuses it
    await saveSignInReturn({ kind: "file", file: new File(["%PDF"], "cv.pdf") }, "", {});
    expect(await takeSignInReturn()).toEqual({ kind: "file", file: null });
  });
});
