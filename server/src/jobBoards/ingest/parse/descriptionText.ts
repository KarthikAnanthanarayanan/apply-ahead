// Turns a job's board data into plain text: the words of its description, without HTML.
import { load } from "cheerio/slim";
import { decodeHTMLStrict } from "entities/decode";
import { records, stringOrNull } from "../../clients/common/http.js";
import type { JobBoard } from "../../clients/common/types.js";

// Parses job's description from raw description string (could contain html chars etc.) -> string
export function jobDescription(jobBoard: JobBoard, boardData: Record<string, unknown>): string {
  let html: unknown;
  switch (jobBoard) {
    case "ashby":
      return stringOrNull(boardData.descriptionPlain) ?? "";
    case "lever": {
      // Lever keeps requirements and responsibilities in lists: [{ text: "Requirements", content: "<li>…</li>" }]
      const lists = records(boardData.lists).map((list) => {
        const content = stringOrNull(list.content);
        return [stringOrNull(list.text), content && htmlToText(content)].filter(Boolean).join("\n");
      });
      return [stringOrNull(boardData.descriptionPlain), ...lists, stringOrNull(boardData.additionalPlain)].filter(Boolean).join("\n");
    }
    case "greenhouse":
      html = boardData.content;
      break;
    case "teamtailor":
      html = boardData.content_html;
      break;
    case "workable":
    case "prosple":
    case "workday":
    case "bamboohr":
    case "jobadder":
    case "rippling":
    case "smartrecruiters":
    case "oracle":
      html = boardData.description;
  }
  const text = stringOrNull(html);
  // Greenhouse and some Workday sites escape their HTML once more ("&lt;p&gt;", "&amp;#xa;"), so entities are decoded
  // before tags are removed.
  return text ? htmlToText(decodeHTMLStrict(text)) : "";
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
