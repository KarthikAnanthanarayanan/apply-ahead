// Builds what's saved for a job (raw_data): only what has no column of its own.
import { createHash } from "node:crypto";
import { normaliseTitle } from "../../../../../database/queries/titles.js";
import { embeddingText } from "../../../ai/embedAndSave.js";
import type { Level } from "../../../resumes/profile.js";
import type { JobBoard } from "../../clients/common/types.js";
import { adWithoutCompanyBoilerplate } from "./adWithoutBoilerplate.js";
import { jobDescription } from "./descriptionText.js";
import { baseTitle } from "./levelAndPay.js";

// Rewrites the whole raw_data of a new or changed job: its ad (the description without its company's boilerplate), its
// level, the key of its content text (content_key) and its title without stage words (clean_title, title_embeddings'
// key), and the description itself when the board's listing has none (DESCRIPTION_FETCHERS reads it back).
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
