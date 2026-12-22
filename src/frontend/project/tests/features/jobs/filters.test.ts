import { describe, expect, it } from "vitest";
import type { Job } from "../../../../api/jobs";
import { filterCount, passesFilters, type Filters } from "../../../../features/jobs/filters";
import { readClicks, saveClicks } from "../../../../features/jobs/visitorClicks";

const job = (patch: Partial<Job>) =>
  ({ jobId: "j", title: "t", company: null, location: null, workMode: null, employmentType: null, ...patch }) as Job;

describe("a visitor's clicks", () => {
  it("are kept on the device in the order saved", () => {
    expect(readClicks()).toEqual([]);
    saveClicks([
      { job: job({ jobId: "b" }), at: "2026-12-20" },
      { job: job({}), at: "2026-12-19" },
    ]);
    expect(readClicks().map((click) => click.job.jobId)).toEqual(["b", "j"]);
    localStorage.clear();
  });
});

describe("passesFilters", () => {
  it("passes every job with no filter on", () => {
    expect(passesFilters(job({}), {})).toBe(true);
  });

  it("finds a state's code in the location as a whole word, more places or not", () => {
    expect(passesFilters(job({ location: "Sydney NSW +3" }), { where: ["NSW"] })).toBe(true);
    expect(passesFilters(job({ location: "Melbourne VIC" }), { where: ["NSW"] })).toBe(false);
    expect(passesFilters(job({ location: "Swansea" }), { where: ["SA"] })).toBe(false);
    expect(passesFilters(job({ location: "Adelaide SA" }), { where: ["SA"] })).toBe(true);
    expect(passesFilters(job({ location: "Queensland" }), { where: ["QLD"] })).toBe(true);
  });

  it("passes a remote job for every location", () => {
    expect(passesFilters(job({ location: "Remote (Australia)", workMode: "remote" }), { where: ["TAS"] })).toBe(true);
    expect(passesFilters(job({ location: "Perth WA", workMode: "remote" }), { where: ["NT"] })).toBe(true);
  });

  it("passes any value within a group", () => {
    const filters: Filters = { where: ["VIC", "NSW"], type: ["internship", "graduate"] };
    expect(passesFilters(job({ location: "Melbourne VIC", employmentType: "graduate" }), filters)).toBe(true);
    expect(passesFilters(job({ location: "Sydney NSW", employmentType: "internship" }), filters)).toBe(true);
  });

  it("needs every group on to pass", () => {
    const filters: Filters = { where: ["VIC"], mode: ["hybrid"], type: ["internship"] };
    expect(passesFilters(job({ location: "Melbourne VIC", workMode: "hybrid", employmentType: "internship" }), filters)).toBe(true);
    expect(passesFilters(job({ location: "Melbourne VIC", workMode: "on_site", employmentType: "internship" }), filters)).toBe(false);
    expect(passesFilters(job({ location: "Melbourne VIC", workMode: "hybrid", employmentType: "full_time" }), filters)).toBe(false);
    expect(passesFilters(job({ location: "Melbourne VIC", workMode: "hybrid", employmentType: null }), filters)).toBe(false);
  });
});

describe("the filters themselves", () => {
  it("count", () => {
    expect(filterCount({ where: ["VIC"], type: ["internship"] })).toBe(2);
  });
});
