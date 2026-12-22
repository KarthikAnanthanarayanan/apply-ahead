import { createHash } from "node:crypto";
import { normaliseTitle } from "../../../../database/queries/matching/ai/embedding/shared/titles.js";
import type { Level } from "../../../matching/profile/helpers/profileSchemas.js";
import type { JobRow } from "../ingestJobs.js";
import type { JobBoard } from "../../clients/common/types.js";
import { hasSeparateDescriptions } from "../../clients/index.js";
import { adWithoutCompanyBoilerplate } from "./adWithoutBoilerplate.js";
import { jobDescription } from "./descriptionText.js";
import { baseTitle } from "./levelAndPay.js";

// The job's columns read from its board data: its ad without its employer's boilerplate, the key of its content, its level
// and clean title, and its description for a board whose listing has none (fetched job by job, so kept for the next night).
export function jobDataToSave(
  jobBoard: JobBoard,
  title: string,
  rawData: Record<string, unknown>,
  level: Level | undefined,
  boilerplate: ReadonlySet<string>,
): Required<Pick<JobRow, "description" | "ad" | "level" | "content_key" | "clean_title">> {
  const ad = adWithoutCompanyBoilerplate(jobDescription(jobBoard, rawData), boilerplate);
  return {
    description: hasSeparateDescriptions(jobBoard) && typeof rawData.description === "string" ? rawData.description : null,
    ad,
    level: level ?? null,
    content_key: ad ? createHash("sha256").update(`title: ${title} | text: ${ad}`).digest("hex") : null, // of the text jobContents.ts embeds
    clean_title: baseTitle(normaliseTitle(title)),
  };
}
