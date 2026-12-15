// Builds what's saved for a job (raw_data): only what has no column of its own.
import { createHash } from "node:crypto";
import { normaliseTitle } from "../../../../../database/queries/titles.js";
import { embeddingText } from "../../../matching/embedding/embedAndSave.js";
import type { Level } from "../../../matching/profile/profileSchemas.js";
import type { JobBoard } from "../../clients/common/types.js";
import { adWithoutCompanyBoilerplate } from "./adWithoutBoilerplate.js";
import { jobDescription } from "./descriptionText.js";
import { baseTitle } from "./levelAndPay.js";

// Extra metadata
export function jobDataToSave(
  jobBoard: JobBoard,
  title: string,
  rawData: Record<string, unknown>,
  level: Level | undefined,
  boilerplate: ReadonlySet<string>,
): Record<string, unknown> {
  const ad = adWithoutCompanyBoilerplate(jobDescription(jobBoard, rawData), boilerplate);
  const saved = {
    description: rawData.description,
    ad,
    level,
    content_key: ad ? createHash("sha256").update(embeddingText({ title, ad })).digest("hex") : undefined,
    clean_title: baseTitle(normaliseTitle(title)),
  };
  return Object.fromEntries(Object.entries(saved).filter(([, value]) => value !== undefined));
}
