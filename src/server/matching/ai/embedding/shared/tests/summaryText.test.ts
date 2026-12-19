import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normaliseTitle } from "../../../../../../database/queries/matching/ai/embedding/shared/titles.js";
import { baseTitle } from "../../../../../jobBoards/ingest/parse/levelAndPay.js";
import type { ConfirmedProfile } from "../../../../profile/helpers/profileSchemas.js";
import { roleSummaries } from "../../profiles/profileSummaries.js";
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

  it("are the same text for a student's wanted role and a job with that role and level", () => {
    const student = { wanted_roles: ["Graduate Data Analyst"], level: "entry", years_experience: 0 } as ConfirmedProfile;
    const jobCleanTitle = baseTitle(normaliseTitle("Data Analyst")); // as ingest saves jobs.clean_title
    assert.deepEqual(roleSummaries(student), [jobSummaryText(jobCleanTitle, "entry")]);
    assert.deepEqual(roleSummaries(student), ["Role: data analyst. Level: entry."]);
  });
});
