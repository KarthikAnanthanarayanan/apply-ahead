import { afterEach, describe, expect, it } from "vitest";
import { saveSignInReturn, takeSignInReturn } from "../../../../features/auth/signInReturn";

afterEach(() => window.sessionStorage.clear());

describe("signInReturn", () => {
  it("gives back the pending work once", async () => {
    await saveSignInReturn({ kind: "basics" });
    expect(await takeSignInReturn()).toEqual({ kind: "basics", file: null });
    expect(await takeSignInReturn()).toBeNull();
  });

  it("gives back login when nothing was pending", async () => {
    await saveSignInReturn(null);
    expect(await takeSignInReturn()).toEqual({ kind: "login", file: null });
  });

  it("still saves the return when the resume can't be kept", async () => {
    // jsdom has no IndexedDB, like a browser that refuses it
    await saveSignInReturn({ kind: "file", file: new File(["%PDF"], "cv.pdf") });
    expect(await takeSignInReturn()).toEqual({ kind: "file", file: null });
  });
});
