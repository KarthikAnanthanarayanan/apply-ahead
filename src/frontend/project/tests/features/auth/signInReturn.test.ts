import { afterEach, describe, expect, it } from "vitest";
import { blankDraft } from "../../../../features/profile/draft";
import { forgetSignInReturn, saveSignInReturn, takeSignInReturn } from "../../../../features/auth/signInReturn";

const draft = { ...blankDraft, roles: ["Electrician"], institution: "TAFE NSW" };

afterEach(() => window.sessionStorage.clear());

describe("signInReturn", () => {
  it("gives back the page, draft and pending work once", async () => {
    await saveSignInReturn("profile", draft, false, { kind: "basics" });
    expect(takeSignInReturn()).toEqual({ view: "profile", draft, pending: "basics", returning: false });
    expect(takeSignInReturn()).toBeNull();
  });

  it("still saves the return when the resume can't be kept", async () => {
    // jsdom has no IndexedDB, like a browser that refuses it
    await saveSignInReturn("profile", draft, false, { kind: "file", file: new File(["%PDF"], "cv.pdf") });
    expect(takeSignInReturn()?.pending).toBe("file");
  });

  it("forgets a saved return", async () => {
    await saveSignInReturn("jobs", draft, true, null);
    forgetSignInReturn();
    expect(takeSignInReturn()).toBeNull();
  });
});
