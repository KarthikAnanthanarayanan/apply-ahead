import { afterEach, describe, expect, it } from "vitest";
import { forgetSignInReturn, saveSignInReturn, takeSignInReturn } from "../../../../features/auth/signInReturn";

afterEach(() => window.sessionStorage.clear());

describe("signInReturn", () => {
  it("gives back the pending work once", async () => {
    await saveSignInReturn({ kind: "basics" });
    expect(takeSignInReturn()).toBe("basics");
    expect(takeSignInReturn()).toBeNull();
  });

  it("gives back login when nothing was pending", async () => {
    await saveSignInReturn(null);
    expect(takeSignInReturn()).toBe("login");
  });

  it("still saves the return when the resume can't be kept", async () => {
    // jsdom has no IndexedDB, like a browser that refuses it
    await saveSignInReturn({ kind: "file", file: new File(["%PDF"], "cv.pdf") });
    expect(takeSignInReturn()).toBe("file");
  });

  it("forgets a saved return", async () => {
    await saveSignInReturn(null);
    forgetSignInReturn();
    expect(takeSignInReturn()).toBeNull();
  });
});
