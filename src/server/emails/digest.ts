import { escapeUTF8 } from "entities";
import { databasePool } from "../../database/client.js";
import { loadYoursRows } from "../../database/queries/jobBoards/feed/matches.js";
import { type DigestUser, areMatchesStale, loadDigestUsers } from "../../database/queries/matching/profile/profiles.js";
import { settings } from "../../env/server.js";
import { request } from "../jobBoards/clients/common/http.js";
import { type Match, toMatch } from "../jobBoards/feed/shared.js";
import { sydneyDay } from "../jobBoards/ingest/parse/workModeJobTypeAndDate.js";
import { scoreMatches } from "../matching/matching/scoreMatches.js";

const APP_URL = "https://applyahead.com.au";
const CONTACT = "karthik@applyahead.com.au";
const JOBS_PER_DIGEST = 5;
const STRONG_SCORE = 80;

export function formatDigest(user: Pick<DigestUser, "name">, jobs: Match[], total: number): { subject: string; html: string } {
  const subject = "🎯 Could be your offer";
  const firstName = escapeUTF8(user.name?.trim().split(/\s+/)[0] || "there");
  const top = jobs[0]!;
  const rest = jobs.slice(1);
  const others = total - jobs.length;
  const strong = (top.matchScore ?? 0) >= STRONG_SCORE;
  const topUrl = escapeUTF8(top.applyUrl ?? APP_URL);
  const place = top.workMode === "remote" ? ", and it's remote" : top.location ? `, and it's in ${escapeUTF8(top.location)}` : "";
  const preheader = `${top.matchScore}% match. ${total === 1 ? "1 new job" : `1 job out of ${total}`}${place}.`;
  const cards = rest.map((job) => {
    const url = escapeUTF8(job.applyUrl ?? APP_URL);
    return `<tr><td style="padding:0 28px 12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #d9e1ee;border-radius:12px;border-collapse:separate"><tr>
<td width="84" align="center" valign="middle" bgcolor="#eef4ff" style="border-radius:11px 0 0 11px;font-family:Arial,Helvetica,sans-serif;font-size:24px;font-weight:bold;color:#1a56c4;padding:18px 0">${job.matchScore}%</td>
<td valign="middle" style="padding:14px 16px;font-family:Arial,Helvetica,sans-serif"><a href="${url}" style="font-size:17px;line-height:23px;font-weight:bold;color:#14213d;text-decoration:none">${escapeUTF8(job.title)}</a><br><span style="font-size:14px;line-height:21px;color:#52607a">${joinDetails([job.company, job.location])}</span><div style="padding-top:8px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td width="${job.matchScore}%" bgcolor="#1a66db" style="height:6px;font-size:0;line-height:0;border-radius:6px 0 0 6px">&nbsp;</td><td bgcolor="#e3eaf6" style="height:6px;font-size:0;line-height:0;border-radius:0 6px 6px 0">&nbsp;</td></tr></table></div></td>
<td width="44" align="center" valign="middle" style="font-family:Arial,Helvetica,sans-serif;font-size:20px;font-weight:bold;padding-right:12px"><a href="${url}" style="color:#1a56c4;text-decoration:none">&rarr;</a></td></tr></table></td></tr>`;
  });
  const moreMatches =
    rest.length === 0
      ? ""
      : `
<tr><td style="padding:28px 28px 14px;font-size:20px;line-height:26px;font-weight:bold">${rest.length} more strong ${rest.length === 1 ? "match" : "matches"}</td></tr>${cards.join("")}`;
  const seeOthers =
    others === 0
      ? ""
      : `
<tr><td align="center" style="padding:12px 28px 30px;font-size:16px;line-height:24px"><a href="${APP_URL}" style="font-weight:bold;color:#1a56c4">See the other ${others === 1 ? "one" : others} ranked for you &rarr;</a></td></tr>`;
  const html = `<!DOCTYPE html>
<html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${subject}</title>
</head>
<body style="margin:0;padding:0;background-color:#f3f6fb">
<div style="display:none;max-height:0;overflow:hidden">${preheader}${"&#847;&zwnj;&nbsp;".repeat(60)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f3f6fb"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px"><tr><td>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="font-family:Arial,Helvetica,sans-serif;color:#14213d">
<tr><td style="padding:22px 28px 20px;font-size:17px;line-height:26px"><b style="color:#1a66db;font-size:18px">ApplyAhead</b><br><br>Hey ${firstName}, we scored <b>${total} new ${total === 1 ? "job" : "jobs"}</b> after reading your resume. Here's the best one!</td></tr>
<tr><td bgcolor="#14213d" style="padding:30px 28px 32px;color:#ffffff">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#ffd23f" style="border-radius:20px;padding:6px 14px;font-size:13px;line-height:16px;font-weight:bold;color:#14213d">&#9733; Your top match${total === 1 ? "" : ` of ${total}`}</td></tr></table>
<p style="margin:18px 0 0;font-size:84px;line-height:84px;font-weight:bold;color:#ffd23f">${top.matchScore}%</p>
<p style="margin:4px 0 14px;font-size:16px;line-height:22px;color:#c9d6f0">match with your resume</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td width="${top.matchScore}%" bgcolor="#ffd23f" style="height:10px;font-size:0;line-height:0;border-radius:10px 0 0 10px">&nbsp;</td><td bgcolor="#2c3b5e" style="height:10px;font-size:0;line-height:0;border-radius:0 10px 10px 0">&nbsp;</td></tr></table>
<p style="margin:24px 0 4px;font-size:28px;line-height:34px;font-weight:bold;color:#ffffff">${escapeUTF8(top.title)}</p>
<p style="margin:0 0 ${strong ? 6 : 24}px;font-size:16px;line-height:24px;color:#c9d6f0">${joinDetails([top.company, top.location, postedAgo(top.postedAt)])}</p>${
    strong
      ? `
<p style="margin:0 0 24px;font-size:18px;line-height:26px;font-weight:bold;color:#ffffff">This one fits you. Go get it.</p>`
      : ""
  }
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#ffd23f" style="border-radius:10px"><a href="${topUrl}" style="display:block;padding:17px 28px;font-size:18px;line-height:22px;font-weight:bold;color:#14213d;text-decoration:none">Open your match &rarr;</a></td></tr></table>
</td></tr>${moreMatches}${seeOthers}
<tr><td style="padding:16px 28px;border-top:1px solid #d9e1ee;font-size:13px;line-height:20px;color:#52607a">You're getting this because you have an ApplyAhead account.<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px"><tr><td style="border:1px solid #d9e1ee;border-radius:8px"><a href="mailto:${CONTACT}?subject=Unsubscribe" style="display:block;padding:9px 18px;font-size:14px;line-height:20px;font-weight:bold;color:#52607a;text-decoration:none">Unsubscribe</a></td></tr></table></td></tr></table>
</td></tr></table>
</td></tr></table>
</body></html>`;
  return { subject, html };
}

function joinDetails(details: (string | null)[]): string {
  return details
    .filter((text) => text !== null)
    .map(escapeUTF8)
    .join(" &middot; ");
}

function postedAgo(postedAt: string | null): string | null {
  if (postedAt === null) return null;
  const days = Math.max(0, (sydneyDay(Date.now()) - sydneyDay(postedAt)) / (24 * 60 * 60 * 1000));
  return days === 0 ? "Posted today" : days === 1 ? "Posted 1 day ago" : `Posted ${days} days ago`;
}

export async function sendDigests(): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  for (const user of await loadDigestUsers()) {
    try {
      if (await areMatchesStale(user.id)) await scoreMatches(user.id);
      const matches = await loadYoursRows({}, 10_000, null, user.id);
      const newMatches = matches.filter(
        (match) => match.changed_at > user.email_at && sydneyDay(match.posted_at) >= sydneyDay(user.email_at.getTime()),
      );
      const jobs = newMatches.slice(0, JOBS_PER_DIGEST).map(toMatch);
      if (jobs.length > 0) {
        const email = {
          from: `Karthik from ApplyAhead <${CONTACT}>`,
          to: user.email,
          ...formatDigest(user, jobs, newMatches.length),
          headers: { "List-Unsubscribe": `<mailto:${CONTACT}?subject=Unsubscribe>` },
        };
        if (settings.resendApiKey === null) {
          console.log("Digest email, logged instead of sent:", email);
        } else {
          const sent = await request("https://api.resend.com/emails", email, {
            Authorization: `Bearer ${settings.resendApiKey}`,
            "Idempotency-Key": `digest-${user.id}-${today}`,
          });
          if (!sent.ok) throw new Error(`Resend: ${sent.reason}`);
        }
      }
      await databasePool().query("update profiles set email_at = now() where id = $1", [user.id]);
    } catch (err) {
      console.error(`The digest for user ${user.id} failed:`, err);
    }
  }
}
