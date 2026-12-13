import { load } from "cheerio/slim";
import { decodeHTMLStrict } from "entities/decode";
import { isRecord, stringOrNull } from "../../clients/common/http.js";

// The board fields jobDescription reads an ad's text from.
export const AD_TEXT_KEYS = ["descriptionPlain", "content", "description", "content_html", "lists", "additionalPlain"] as const;

// A job's description as plain text from its stored board data, cut at a word to maxChars. Empty when there is none
// (a Workday or BambooHR job whose description hasn't been fetched yet).
export function jobDescription(raw: unknown, maxChars = Infinity): string {
  if (!isRecord(raw)) return "";
  const plain = stringOrNull(raw.descriptionPlain); // Lever, Ashby
  // Greenhouse's content is HTML escaped once more ("&lt;p&gt;"), so entities are decoded before tags are removed.
  const html = stringOrNull(raw.content) ?? stringOrNull(raw.description) ?? stringOrNull(raw.content_html); // description: also Workday, BambooHR
  const text = plain ?? (html ? htmlToText(decodeHTMLStrict(html)) : "");
  // Lever keeps requirements and responsibilities in lists: [{ text: "Requirements", content: "<li>…</li>" }], and its
  // closing section (often requirements or benefits) in additionalPlain.
  const lists = (Array.isArray(raw.lists) ? raw.lists : []).filter(isRecord).map((list) => {
    const content = stringOrNull(list.content);
    return [stringOrNull(list.text) ?? "", content ? htmlToText(content) : ""].filter(Boolean).join("\n");
  });
  const description = [text, ...lists, stringOrNull(raw.additionalPlain) ?? ""].filter(Boolean).join("\n");
  if (description.length <= maxChars) return description;
  const cut = description.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > maxChars * 0.8 ? cut.slice(0, lastSpace) : cut}…`;
}

// Read up to 200 KB of a description: htmlparser2 slows quadratically on deeply nested unclosed tags, so a huge one would
// stall ingest.
const MAX_HTML_CHARS = 200_000;
const LINE_ENDS = new Set(["br", "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ul", "ol"]);

// The text, read in one walk over the parsed page: cheerio's text() recurses once per level (a few thousand nested tags
// overflow the stack), and editing the tree first (.after on every <p>) takes time quadratic in the number of tags.
export function htmlToText(html: string): string {
  let text = "";
  let node = load(html.slice(0, MAX_HTML_CHARS)).root()[0]!.firstChild;
  while (node) {
    if (node.type === "text") text += node.data;
    if (node.type === "script" || node.type === "style") text += " ";
    else if ("name" in node && node.name === "li") text += "\n- ";
    if (node.type === "tag" && node.firstChild) {
      node = node.firstChild;
      continue;
    }
    // Leave this node, and every parent it's the last child of.
    for (;;) {
      if ("name" in node && LINE_ENDS.has(node.name)) text += "\n";
      if (node.next) {
        node = node.next;
        break;
      }
      node = node.parent as typeof node;
      if (!node) break;
    }
  }
  return text
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();
}

// A job's ad as matching reads it: its lines without the paragraphs its company repeats in other ads (who the company is,
// benefits, how to apply). Built at ingest.
export const MIN_AD_CHARS = 300; // fewer left than this and the job counts as having no ad
export const MAX_AD_CHARS = 6_000;
// A paragraph in this many of a company's ads is the company's, not the job's.
const REPEATED_IN_ADS = 3;

function adLines(raw: unknown): string[] {
  return jobDescription(raw)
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

// The paragraphs found in at least REPEATED_IN_ADS of these ads, one company's, by paragraphKey. An ad listed more than
// once (the same text for several places) counts once.
export function repeatedParagraphs(raws: unknown[]): Set<string> {
  const counts = new Map<string, number>();
  const seenAds = new Set<string>();
  for (const raw of raws) {
    const lines = adLines(raw);
    const ad = lines.join("\n");
    if (seenAds.has(ad)) continue;
    seenAds.add(ad);
    for (const key of new Set(lines.map(paragraphKey).filter(Boolean))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set([...counts].flatMap(([key, count]) => (count >= REPEATED_IN_ADS ? [key] : [])));
}

// The ad without the paragraphs its company repeats in other ads (repeated, from repeatedParagraphs), at most
// MAX_AD_CHARS. When that leaves under MIN_AD_CHARS (a company's templated ads, where they're the job's own duties and
// requirements), it's the whole ad. Null when even the whole ad is under MIN_AD_CHARS: the job has no ad to match on.
export function cleanAd(raw: unknown, repeated: ReadonlySet<string> = new Set()): string | null {
  const lines = adLines(raw);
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
