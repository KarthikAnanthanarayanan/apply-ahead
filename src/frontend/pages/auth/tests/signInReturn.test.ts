import { afterEach, describe, expect, it } from "vitest";
import { EMPTY_PROFILE } from "../helpers/draft";
import { saveSignInReturn, takeSignInReturn } from "../helpers/signInReturn";

const draft = {
  ...EMPTY_PROFILE,
  wanted_roles: ["Electrician"],
  education: [{ qualification: "", institution: "TAFE NSW", graduation_year: null, completed: true, grade: null }],
};

afterEach(() => window.sessionStorage.clear());

describe("signInReturn", () => {
  it("gives back the basics with their draft once", async () => {
    await saveSignInReturn({ kind: "basics", draft });
    expect(await takeSignInReturn()).toEqual({ kind: "basics", draft });
    expect(await takeSignInReturn()).toBeNull();
  });

  it("gives back login when nothing was pending", async () => {
    await saveSignInReturn(null);
    expect(await takeSignInReturn()).toEqual({ kind: "login" });
  });

  it("still saves the return when the resume can't be kept", async () => {
    // jsdom has no IndexedDB, like a browser that refuses it
    await saveSignInReturn({ kind: "file", file: new File(["%PDF"], "cv.pdf") });
    expect(await takeSignInReturn()).toEqual({ kind: "file", file: null });
  });
});
