import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobSummaryText, summaryText } from "../summaryText.js";

describe("summaries", () => {
  it("give a job's title without stage or seniority words, and its level", () => {
    assert.equal(jobSummaryText("graduate registered nurse", "entry"), "Role: registered nurse. Level: entry.");
  });

  it("say any level for a job that states none", () => {
    assert.equal(jobSummaryText("chef", undefined), "Role: chef. Level: any.");
  });

  it("give a role at the user's level, as a job like it would read", () => {
    assert.equal(summaryText("registered nurse", "entry"), jobSummaryText("registered nurse", "entry"));
  });
});
