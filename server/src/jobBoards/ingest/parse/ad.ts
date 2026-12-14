// A job's ad as matching reads it: its lines without the paragraphs its company repeats in other ads (who the company is,
// benefits, how to apply). Built at ingest.
export const MIN_AD_CHARS = 300; // fewer left than this and the job counts as having no ad
export const MAX_AD_CHARS = 6_000;
// A paragraph in this many of a company's ads is the company's, not the job's.
const REPEATED_IN_ADS = 3;

function adLines(description: string): string[] {
  return description
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

// A paragraph as it's compared across a company's ads: its words, in lower case.
export function paragraphKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// The paragraphs found in at least REPEATED_IN_ADS of these ads (jobDescription), one company's, by paragraphKey. An ad
// listed more than once (the same text for several places) counts once.
export function repeatedParagraphs(descriptions: string[]): Set<string> {
  const counts = new Map<string, number>();
  const seenAds = new Set<string>();
  for (const description of descriptions) {
    const lines = adLines(description);
    const ad = lines.join("\n");
    if (seenAds.has(ad)) continue;
    seenAds.add(ad);
    for (const key of new Set(lines.map(paragraphKey).filter(Boolean))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set([...counts].flatMap(([key, count]) => (count >= REPEATED_IN_ADS ? [key] : [])));
}

// The ad, from its description (jobDescription), without the paragraphs its company repeats in other ads (repeated,
// from repeatedParagraphs), at most MAX_AD_CHARS. When that leaves under MIN_AD_CHARS (a company's templated ads, where
// they're the job's own duties and requirements), it's the whole ad. Null when even the whole ad is under MIN_AD_CHARS:
// the job has no ad to match on.
export function cleanAd(description: string, repeated: ReadonlySet<string> = new Set()): string | null {
  const lines = adLines(description);
  const unrepeated = lines.filter((line) => !repeated.has(paragraphKey(line)));
  const kept = length(unrepeated) >= MIN_AD_CHARS ? unrepeated : lines;
  return length(kept) >= MIN_AD_CHARS ? capped(kept) : null;
}

function length(lines: string[]): number {
  return lines.reduce((sum, line) => sum + line.length + 1, 0) - (lines.length > 0 ? 1 : 0);
}

// The lines joined, cut at the last whole line within MAX_AD_CHARS (or at a word, when the first line is longer).
function capped(lines: string[]): string {
  const text = lines.join("\n");
  if (text.length <= MAX_AD_CHARS) return text;
  const part = text.slice(0, MAX_AD_CHARS - 1);
  const cut = part.lastIndexOf("\n");
  if (cut > MAX_AD_CHARS / 2) return `${part.slice(0, cut)}\n…`;
  const space = part.lastIndexOf(" ");
  return `${space > MAX_AD_CHARS / 2 ? part.slice(0, space) : part}…`;
}
