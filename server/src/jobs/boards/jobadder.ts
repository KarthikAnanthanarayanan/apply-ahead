import { jobDate, request, validJob, type AtsJob, type FetchDescriptionResult, type FetchJobsResult } from "./shared/http.js";
import { withMetadata } from "../metadata.js";
import { placeJob } from "../location/normalise.js";
import { load } from "cheerio/slim";
import { statedDay } from "../../shared/time.js";

const HOST = "https://clientapps.jobadder.com";

// A careers page lists every job on one page: { id }/{ name } is the client's numeric id and its page's name. A client
// that doesn't exist, or a wrong name, still answers 200, with a page titled "clientapps.jobadder.com" and no jobs.
export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const res = await request(`${HOST}/${companyBoardId}`, { text: true });
  if (!res.ok) return res;
  const html = String(res.body);
  if (load(html)("title").text().trim() === "clientapps.jobadder.com") return { ok: false, reason: "board not found (no careers page)" };

  const jobs = readJobList(html, companyBoardId).map(({ id, title, date, details }): AtsJob => {
    // details: category, sometimes a sub-category, then the location, then the work type.
    const location = details.length >= 2 ? details[details.length - 2]! : null;
    return {
      boardJobId: id,
      title,
      ...placeJob({ locations: [{ text: location }] }),
      ...withMetadata("jobadder", { date, details }, title),
      applyUrl: `${HOST}/${companyBoardId}/${id}`,
      updatedAt: jobDate(null, date),
      raw: { id, title, date, details },
    };
  });
  return { ok: true, jobs };
}

interface ListedJob {
  id: string;
  title: string;
  date: string | null;
  details: string[];
}

// Each job is a card: <div class="pricing-item price_item2"><h2><a href="/{client}/{job id}/{slug}" class="viewjob">
// title</a></h2><h3><sub>02nd December, 2026</sub></h3><ul class="list"><li>...</li></ul>...</div>.
export function readJobList(html: string, companyBoardId: string): ListedJob[] {
  const $ = load(html);
  const jobs: ListedJob[] = [];
  const seen = new Set<string>();
  for (const element of $("div.pricing-item.price_item2").toArray()) {
    const card = $(element);
    const link = card.find("a.viewjob").first();
    const [, id] =
      link.attr("href")?.match(new RegExp(`^/${companyBoardId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(\\d+)(?:/|$)`, "i")) ?? [];
    const valid = validJob(id, link.text());
    if (!valid || seen.has(valid.id)) continue;
    seen.add(valid.id);
    // "02nd December, 2026" -> "2026-12-02T00:00:00.000Z", the day as listed.
    const day = statedDay(card.find("sub").first().text());
    const details = card
      .find("li")
      .toArray()
      .map((li) => $(li).text().replace(/\s+/g, " ").trim())
      .filter(Boolean);
    jobs.push({ id: valid.id, title: valid.title, date: day === null ? null : new Date(day).toISOString(), details });
  }
  return jobs;
}

// The ad on the job's own page, from the paragraph after its date to its apply button: the ad's lists close that
// paragraph, so they and the text between them follow it.
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const res = await request(`${HOST}/${companyBoardId}/${encodeURIComponent(id)}`, { text: true });
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  const $ = load(String(res.body));
  const ad = $("h3:has(sub) + p.job_snippet");
  let description = ad.html() ?? "";
  for (let node = ad[0]?.next; node && !$(node).is('a[href$="/apply"]'); node = node.next) description += $.html(node);
  return { ok: true, description: description.trim() || null };
}
