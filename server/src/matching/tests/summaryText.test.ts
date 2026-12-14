import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobSummaryText, summaryText } from "../summaryText.js";

function accountantLevel(facts: Parameters<typeof jobSummaryText>[1]) {
  return jobSummaryText("accountant", facts).match(/Level: (\w+)/)![1];
}

describe("summaries", () => {
  it("give a job's title without stage or seniority words, and its level", () => {
    assert.equal(
      jobSummaryText("graduate registered nurse", { level: "entry", stage: "graduate" }),
      "Role: registered nurse. Level: entry.",
    );
  });

  it("say any level for a job that states none", () => {
    assert.equal(jobSummaryText("chef", {}), "Role: chef. Level: any.");
  });

  it("give a senior job leading a team or an organisation as lead or executive", () => {
    assert.deepEqual(
      [
        accountantLevel({ level: "entry", stage: "internship" }),
        accountantLevel({ level: "mid" }),
        accountantLevel({ level: "senior", leads: "lead" }),
        accountantLevel({ level: "senior", leads: "exec" }),
      ],
      ["entry", "mid", "lead", "executive"],
    );
  });

  it("give a role at the user's level, as a job like it would read", () => {
    assert.equal(summaryText("registered nurse", "entry"), jobSummaryText("registered nurse", { level: "entry" }));
  });
});
