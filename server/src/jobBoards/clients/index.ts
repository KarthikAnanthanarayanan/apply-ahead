import * as ashby from "./boards/ashby.js";
import * as bamboohr from "./boards/bamboohr.js";
import * as greenhouse from "./boards/greenhouse.js";
import * as jobadder from "./boards/jobadder.js";
import * as lever from "./boards/lever.js";
import * as oracle from "./boards/oracle.js";
import * as prosple from "./boards/prosple.js";
import * as rippling from "./boards/rippling.js";
import * as smartrecruiters from "./boards/smartrecruiters.js";
import * as teamtailor from "./boards/teamtailor.js";
import * as workable from "./boards/workable.js";
import * as workday from "./boards/workday.js";
import type { FetchJobsResult, JobBoard } from "./common/types.js";
import { errorMessage } from "../../env/errorMessage.js";

const FETCHERS: Record<JobBoard, (companyBoardId: string, knownIds?: Set<string>) => Promise<FetchJobsResult>> = {
  greenhouse: greenhouse.fetchJobs,
  lever: lever.fetchJobs,
  ashby: ashby.fetchJobs,
  workday: workday.fetchJobs,
  workable: workable.fetchJobs,
  teamtailor: teamtailor.fetchJobs,
  bamboohr: bamboohr.fetchJobs,
  smartrecruiters: smartrecruiters.fetchJobs,
  rippling: rippling.fetchJobs,
  jobadder: jobadder.fetchJobs,
  oracle: oracle.fetchJobs,
  prosple: prosple.fetchJobs,
};

// A fetcher that throws on a board's unexpected data (a malformed URL in it...) fails AND doesn't throw
// It just connects us to the specific fetcher function
export async function fetchJobs(jobBoard: JobBoard, companyBoardId: string, storedJobIds?: Set<string>): Promise<FetchJobsResult> {
  try {
    return await FETCHERS[jobBoard](companyBoardId, storedJobIds);
  } catch (err) {
    return { ok: false, reason: `the fetcher failed: ${errorMessage(err)}` };
  }
}

// Nested description fetchers
export const DESCRIPTION_FETCHERS = {
  workday: workday.fetchDescription,
  bamboohr: bamboohr.fetchDescription,
  jobadder: jobadder.fetchDescription,
  rippling: rippling.fetchDescription,
  smartrecruiters: smartrecruiters.fetchDescription,
  oracle: oracle.fetchDescription,
};
export type DescriptionBoard = keyof typeof DESCRIPTION_FETCHERS;

export function hasSeparateDescriptions(jobBoard: JobBoard): jobBoard is DescriptionBoard {
  return Object.hasOwn(DESCRIPTION_FETCHERS, jobBoard);
}
