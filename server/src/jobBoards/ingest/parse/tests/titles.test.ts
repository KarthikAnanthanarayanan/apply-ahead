import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { baseTitle, tidyTitle } from "../titles.js";

describe("tidyTitle", () => {
  const CASES: [string, string][] = [
    ["*AI Technical Lead*", "AI Technical Lead"],
    ["*Banking Platforms Consultant (all levels)*", "Banking Platforms Consultant (all levels)"],
    ["Hiring Now - Chef 🔥", "Hiring Now - Chef"],
    ["Retail Assistant - Immediate Start!", "Retail Assistant - Immediate Start"],
    ["ASSOCIATE CREATIVE DIRECTOR, SOCIAL", "Associate Creative Director, Social"],
    ["CENTER MANAGER / PTE TEST ADMINISTRATOR", "Center Manager / PTE Test Administrator"],
    ["CASUAL AM SORTER", "Casual AM Sorter"],
    ["REGISTERED NURSE - ICU", "Registered Nurse - ICU"],
  ];
  for (const [title, tidy] of CASES) it(`${title} -> ${tidy}`, () => assert.equal(tidyTitle(title), tidy));

  it("keeps titles already tidy, and capitals that are acronyms", () => {
    for (const title of [
      "Veterinarian - Urgent Care",
      "C++ Developer",
      "Co-op Student",
      "IT Support Officer",
      "CRA II/ SCRA (NSW/ VIC/ QLD)",
    ])
      assert.equal(tidyTitle(title), title);
  });

  it("leaves a title of nothing but decoration as it was", () => {
    assert.equal(tidyTitle("!!"), "!!");
  });
});

describe("baseTitle", () => {
  it("drops stage and seniority words", () => {
    assert.equal(baseTitle("graduate software engineer"), "software engineer");
    assert.equal(baseTitle("senior software engineer - postgres engine"), "software engineer - postgres engine");
    assert.equal(baseTitle("junior data analyst"), "data analyst");
    assert.equal(baseTitle("software engineering intern"), "software engineering");
    assert.equal(baseTitle("trainee educator | armstrong creek"), "educator | armstrong creek");
  });

  it("tidies what's left: no empty brackets or separators at either end", () => {
    assert.equal(baseTitle("accountant (graduate)"), "accountant");
    assert.equal(baseTitle("senior - marketing manager"), "marketing manager");
  });

  it("keeps words that only contain a stage word, and a title of nothing but stage words whole", () => {
    assert.equal(baseTitle("internal auditor"), "internal auditor");
    assert.equal(baseTitle("seniors lifestyle coordinator"), "seniors lifestyle coordinator");
    assert.equal(baseTitle("graduate"), "graduate");
  });
});
