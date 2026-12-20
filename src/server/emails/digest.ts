import { escapeUTF8 } from "entities";
import { databasePool } from "../../database/client.js";
import { loadYoursRows } from "../../database/queries/jobBoards/feed/matches.js";
import { areMatchesStale, loadDigestUsers } from "../../database/queries/matching/profile/profiles.js";
import { settings } from "../../env/server.js";
import { request } from "../jobBoards/clients/common/http.js";
import { type Match, toMatch } from "../jobBoards/feed/shared.js";
import { scoreMatches } from "../matching/matching/scoreMatches.js";

const APP_URL = "https://applyahead.com.au";
const CONTACT = "karthik@applyahead.com.au";
const JOBS_PER_DIGEST = 5;
const NEW_JOB_DAYS = 5;

export function formatDigest(user: { name: string | null }, jobs: Match[]): { subject: string; html: string } {
  const firstName = user.name?.trim().split(/\s+/)[0];
  const count = jobs.length === 1 ? "1 new job match" : `${jobs.length} new job matches`;
  const cards = jobs.map((job) => {
    const place = [job.company, job.location].filter((text) => text !== null).map(escapeUTF8);
    const url = escapeUTF8(job.applyUrl ?? APP_URL);
    return `
          <tr><td style="padding:0 32px 16px">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #dfe5ee;border-radius:10px;border-collapse:separate">
              <tr><td style="padding:18px 20px;font-family:Arial,Helvetica,sans-serif">
                <p style="margin:0 0 6px;font-size:13px;line-height:18px;font-weight:bold;color:#1a66db">${job.matchScore}% match</p>
                <p style="margin:0 0 4px;font-size:17px;line-height:24px;font-weight:bold"><a href="${url}" style="color:#14213d;text-decoration:none">${escapeUTF8(job.title)}</a></p>
                <p style="margin:0 0 12px;font-size:14px;line-height:20px;color:#56627a">${place.join(" &middot; ")}</p>
                <p style="margin:0;font-size:14px;line-height:20px;font-weight:bold"><a href="${url}" style="color:#1a66db;text-decoration:underline">View job</a></p>
              </td></tr>
            </table>
          </td></tr>`;
  });
  const html = `<!doctype html>
<html lang="en-AU">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${count}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f3f6fb">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f3f6fb">
      <tr><td align="center" style="padding:24px 12px">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:600px;border-radius:14px">
          <tr><td style="padding:28px 32px 0;font-family:Arial,Helvetica,sans-serif;font-size:18px;line-height:24px;font-weight:bold;color:#1a66db">ApplyAhead</td></tr>
          <tr><td style="padding:20px 32px 24px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:24px;color:#14213d">
            <p style="margin:0 0 8px">Hi ${escapeUTF8(firstName || "there")},</p>
            <p style="margin:0">You have ${count} since we last checked in, best match first.</p>
          </td></tr>${cards.join("")}
          <tr><td align="center" style="padding:8px 32px 32px">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr><td align="center" bgcolor="#1a66db" style="border-radius:8px;mso-padding-alt:13px 26px">
                <a href="${APP_URL}" style="display:inline-block;padding:13px 26px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none">See all your matches</a>
              </td></tr>
            </table>
          </td></tr>
        </table>
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
          <tr><td align="center" style="padding:20px 32px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#56627a">
            You’re getting this because you have an <a href="${APP_URL}" style="color:#56627a">ApplyAhead</a> account.<br>
            <a href="mailto:${CONTACT}?subject=Unsubscribe" style="color:#56627a">Unsubscribe</a>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
  return { subject: `${count} for you`, html };
}

export async function sendDigests(): Promise<void> {
  const newSince = Date.now() - NEW_JOB_DAYS * 24 * 60 * 60 * 1000;
  const today = new Date().toISOString().slice(0, 10);
  for (const user of await loadDigestUsers()) {
    try {
      if (await areMatchesStale(user.id)) await scoreMatches(user.id);
      const matches = await loadYoursRows({ words: null, states: null, modes: null, types: null }, 10_000, null, user.id);
      const jobs = matches
        .filter((match) => Date.parse(match.posted_at) > newSince)
        .slice(0, JOBS_PER_DIGEST)
        .map(toMatch);
      if (jobs.length > 0) {
        const email = { from: `Karthik from ApplyAhead <${CONTACT}>`, to: user.email, ...formatDigest(user, jobs) };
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
