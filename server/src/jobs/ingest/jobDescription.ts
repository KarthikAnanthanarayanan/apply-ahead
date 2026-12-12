import { load } from "cheerio/slim";
import { decodeHTMLStrict } from "entities/decode";
import { isRecord, stringOrNull } from "../boards/shared/http.js";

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
