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
        return [stringOrNull(list.text), content && htmlToText(content)].filter(Boolean).join("\n"); // add \n between lines
      });
      return [stringOrNull(boardData.descriptionPlain), ...lists].filter(Boolean).join("\n");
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
  return text ? htmlToText(decodeHTMLStrict(text)) : "";
}

// Cut up to this amount
const MAX_HTML_CHARS = 200_000;
const LINE_ENDS = new Set(["br", "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ul", "ol"]);

// "<h3>About the role</h3><p>Build  APIs &amp; tools.</p><ul><li>SQL</li><li>Python</li></ul><script>track()</script>"
// "About the role\nBuild APIs & tools.\n- SQL\n- Python"
export function htmlToText(html: string): string {
  let text = "";
  let node = load(html.slice(0, MAX_HTML_CHARS)).root()[0]!.firstChild;
  while (node) {
    if (node.type === "text")
      text += node.data; // can't traverse through text as its just text
    else if (node.type === "script" || node.type === "style")
      text += " "; // skip going through script as it is code
    else if ("name" in node && node.name === "li") text += "\n- "; // add newline for list and traverse below

    // traverse through tags as they have nested stuff
    if (node.type === "tag" && node.firstChild) {
      node = node.firstChild;
      continue;
    }

    // Which child next to go to after you finsih traversing a node
    // if its empty climb to parent and in next iteration if its a tag and nested then exit if not climb to that parent and keep repeating this process until u get a another root ot go dow
    while (true) {
      if ("name" in node && LINE_ENDS.has(node.name)) text += "\n"; // add newline for any tag
      if (node.next) {
        // if there is something nested, go to it
        node = node.next; // a next sibling: carry on from there
        break;
      }
      node = node.parent as typeof node; // go up and walk down
      if (!node) break; // climbed past the top: the walk is done
    }
  }

  return text
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();
}
