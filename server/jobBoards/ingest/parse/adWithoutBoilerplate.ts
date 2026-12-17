export const MIN_AD_CHARS = 300; // fewer left than this and the job counts as having no ad
export const MAX_AD_CHARS = 6_000; // longer ads are trimmed to this
const REPEATED_IN_ADS = 3; // A paragraph in this many of a company's ads is the company's, not the job's.

// Paragraphs found in at least REPEATED_IN_ADS of these ads (jobDescription)
// OUTPUTS REPEATED LINES NOT PARAS
export function repeatedParagraphs(descriptions: string[]): Set<string> {
  const counts = new Map<string, number>();
  const seenAds = new Set<string>();
  for (const description of descriptions) {
    const lines = adLines(description); // split to remove spaces
    const ad = lines.join("\n"); // join without spaces
    if (seenAds.has(ad)) continue;
    seenAds.add(ad);
    const keys = new Set(lines.map(paragraphKey).filter(Boolean)); // filter Boolean drops empty keys AND DEDUP
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const boilerplate = new Set<string>();
  for (const [key, count] of counts) if (count >= REPEATED_IN_ADS) boilerplate.add(key);
  return boilerplate;
}

// The job's own ad text for matching, without the company's repeated boilerplate:
//   "About Acme...\nBuild APIs in TypeScript...\nBenefits..." -> "Build APIs in TypeScript..."
export function adWithoutCompanyBoilerplate(description: string, boilerplate: ReadonlySet<string> = new Set()): string | null {
  const lines = adLines(description);
  const withoutBoilerplate = lines.filter((line) => !boilerplate.has(paragraphKey(line)));
  const kept = withoutBoilerplate.join("\n").length >= MIN_AD_CHARS ? withoutBoilerplate : lines;
  const ad = kept.join("\n");
  return ad.length >= MIN_AD_CHARS ? ad.slice(0, MAX_AD_CHARS) : null;
}

// turns a paragraph into a matching key (lowercase, letters and numbers only) so repeated paragraphs match across ads.
export function paragraphKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Splits the description into trimmed, non-empty lines: "Build APIs\n\n  Use TypeScript  \n" -> ["Build APIs", "Use TypeScript"]
function adLines(description: string): string[] {
  return description
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
