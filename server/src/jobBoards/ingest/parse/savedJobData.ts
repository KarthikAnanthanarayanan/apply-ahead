// Builds what's saved for a job (raw_data): its ad, its facts, its summary and its title without stage words.
import { createHash } from "node:crypto";
import { normaliseTitle } from "../../../../../database/queries/titles.js";
import { documentText } from "../../../ai/embeddings.js";
import { jobSummaryText } from "../../../matching/signals.js";
import type { JobBoard } from "../../clients/common/types.js";
import { cleanAd } from "./adWithoutBoilerplate.js";
import { jobDescription } from "./descriptionText.js";
import { jobFacts } from "./levelAndPay.js";
import { baseTitle } from "./titleWithoutLevel.js";

// description: read back for boards whose listing has none (DESCRIPTION_FETCHERS); every other board key is read fresh.
const STORED_KEYS = new Set<string>(["description", "facts", "ad", "content_key", "summary", "clean_title"]);

// Basically rewrites the whole raw_data JSON blob for new and changed jobs
export function storedRaw(
  jobBoard: JobBoard,
  title: string,
  raw: Record<string, unknown>,
  employmentType: string | null,
  repeated: ReadonlySet<string>, // the company's boilerplate paragraphs (repeatedParagraphs)
): Record<string, unknown> {
  const { facts: _facts, content_key: _key, ad: _ad, summary: _summary, clean_title: _title, ...board } = raw;
  const description = jobDescription(jobBoard, board);
  const ad = cleanAd(description, repeated); // takes away boilerplate info
  const facts = jobFacts(title, description, employmentType);
  const normalised = normaliseTitle(title);
  const read = {
    ...board,
    facts,
    summary: jobSummaryText(normalised, facts),
    clean_title: baseTitle(normalised),
    ad,
    ...(ad ? { content_key: createHash("sha256").update(documentText(title, ad)).digest("hex") } : {}),
  };
  return Object.fromEntries(Object.entries(read).filter(([key]) => STORED_KEYS.has(key)));
}
