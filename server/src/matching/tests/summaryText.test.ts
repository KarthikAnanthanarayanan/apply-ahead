import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobSummaryText, summaryText } from "../summaryText.js";

describe("summaries", () => {
  it("give a job's title without stage or seniority words, and its level", () => {
    assert.equal(jobSummaryText("graduate registered nurse", "entry", "graduate"), "Role: registered nurse. Level: entry.");
    assert.equal(jobSummaryText("registered nurse", "mid", "internship"), "Role: registered nurse. Level: mid.");
  });

  it("say entry level for an internship or graduate job that states none, any level for any other", () => {
    assert.equal(jobSummaryText("analyst", undefined, "graduate"), "Role: analyst. Level: entry.");
    assert.equal(jobSummaryText("analyst", undefined, "internship"), "Role: analyst. Level: entry.");
    assert.equal(jobSummaryText("chef", undefined, "full_time"), "Role: chef. Level: any.");
    assert.equal(jobSummaryText("chef", undefined, null), "Role: chef. Level: any.");
  });

  it("give a role at the user's level, as a job like it would read", () => {
    assert.equal(summaryText("registered nurse", "entry"), jobSummaryText("registered nurse", "entry", null));
  });
});
