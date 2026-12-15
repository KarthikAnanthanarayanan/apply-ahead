import { describe, expect, it } from "vitest";
import { headlineLines } from "../headline";

const base = { ready: true, scoring: false, totalJobs: 12486 };

describe("headlineLines", () => {
  it("gives a visitor four lines that end on their next role", () => {
    expect(headlineLines({ ...base, ready: false })).toEqual([
      "Straight from Aus employers",
      "The best side of the job market",
      "Shortlisted for you",
      "Your next role starts here",
    ]);
  });

  it("counts the open jobs while scoring", () => {
    expect(headlineLines({ ...base, scoring: true })).toEqual([
      "Reading 12,486 jobs for you",
      "Matching each one to your profile",
      "Putting your best fits first",
      "Finding your first matches",
    ]);
    expect(headlineLines({ ...base, scoring: true, totalJobs: null })[0]).toBe("Reading every open job for you");
  });

  it("starts and ends on the shortlist being ready once scoring is done", () => {
    expect(headlineLines(base)).toEqual([
      "Your shortlist is ready",
      "Every Australian job",
      "Every Australian internship",
      "Jobs shortlisted for you",
      "Your shortlist is ready",
    ]);
  });
});
