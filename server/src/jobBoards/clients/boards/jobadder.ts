import { load } from "cheerio/slim";
import type { FetchedJob, FetchDescriptionResult, FetchJobsResult } from "../common/types.js";
import { latestDate, request, validIdAndTitle } from "../common/http.js";
import { withMetadata } from "../../ingest/parse/workModeJobTypeAndDate.js";
import { placeJob } from "../../ingest/parse/australianLocation.js";
import { statedDay } from "../../../shared/utils.js";

export async function fetchJobs(companyBoardId: string): Promise<FetchJobsResult> {
  const boardUrl = `https://clientapps.jobadder.com/${companyBoardId}`;
  const res = await request(boardUrl);
  if (!res.ok) return res;
  const $ = load(String(res.body));
  if ($("title").text().trim() === "clientapps.jobadder.com") return { ok: false, reason: "board not found (no careers page)" };

  const jobs = $("div.pricing-item.price_item2")
    .toArray()
    .flatMap((element): FetchedJob[] => {
      const card = $(element);
      const link = card.find("a.viewjob");
      const valid = validIdAndTitle(link.attr("href")?.split("/")[3], link.text()); // href: /{client}/{name}/{job id}/{slug}
      if (!valid) return [];
      const { id, title } = valid;
      const date = latestDate(statedDay(card.find("sub").text())); // "02nd December, 2026"
      const details = card
        .find("li")
        .toArray()
        .map((li) => $(li).text().replace(/\s+/g, " ").trim())
        .filter(Boolean);
      return [
        {
          boardJobId: id,
          title,
          ...placeJob({ locations: [{ text: details.at(-2) ?? null }] }),
          ...withMetadata("jobadder", { date, details }, title),
          applyUrl: `${boardUrl}/${id}`,
          updatedAt: date,
          raw: { id, title, date, details },
        },
      ];
    });
  return { ok: true, jobs };
}

// HTML parsing
export async function fetchDescription(companyBoardId: string, id: string): Promise<FetchDescriptionResult> {
  const res = await request(`https://clientapps.jobadder.com/${companyBoardId}/${encodeURIComponent(id)}`);
  if (!res.ok) return res.status === 404 ? { ok: false, reason: "job not found (404)", status: 404 } : res;
  const $ = load(String(res.body));
  const ad = $("h3:has(sub) + p.job_snippet");
  let description = ad.html() ?? "";
  for (let node = ad[0]?.next; node && !$(node).is('a[href$="/apply"]'); node = node.next) description += $.html(node);
  return { ok: true, description: description.trim() || null };
}
