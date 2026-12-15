import { createHash } from "node:crypto";
import { normaliseTitle } from "../../../../../database/queries/titles.js";
import { embeddingText } from "../../../matching/ai/embedding/jobs/jobContents.js";
import type { Level } from "../../../shared/levels.js";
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
): { description: string | null; ad: string | null; level: Level | null; content_key: string | null; clean_title: string } {
  const ad = adWithoutCompanyBoilerplate(jobDescription(jobBoard, rawData), boilerplate);
  return {
    description: hasSeparateDescriptions(jobBoard) && typeof rawData.description === "string" ? rawData.description : null,
    ad,
    level: level ?? null,
    content_key: ad ? createHash("sha256").update(embeddingText({ title, ad })).digest("hex") : null,
    clean_title: baseTitle(normaliseTitle(title)),
  };
}
