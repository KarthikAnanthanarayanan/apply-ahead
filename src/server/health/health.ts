import { escapeUTF8 } from "entities";
import { databasePool } from "../../database/client.js";
import { settings } from "../../env/server.js";
import { request } from "../jobBoards/clients/common/http.js";
import { HEALTH_EMAIL, SCHEDULE_TIME_ZONE } from "../worker/queues.js";
import { type HealthEmail, readStats, resetMemory } from "./helpers.js";

const ADDRESS = "karthik@applyahead.com.au";
const FONT = "font-family:'Segoe UI',Arial,sans-serif;";

export function healthEmail(email: HealthEmail): { subject: string; html: string } {
  const red = Object.values(email)
    .flat()
    .filter((stat) => stat.red)
    .map((stat) => stat.label);
  const subject = red.length ? "❌" : "✅";
  const preview = red.join(", ").replace(/, (.)/g, (_, first: string) => `, ${first.toLowerCase()}`);
  const body = Object.entries(email).map(([title, stats], i) =>
    [
      `<tr><td colspan="3" style="${FONT}font-size:14px;color:#5f6d82;padding:${i ? "48px" : "0"} 0 8px;">${escapeUTF8(title)}</td></tr>`,
      ...(title === "Functions" || title === "Resources" ? stats.map(barRow) : [numbersRow(stats)]),
    ].join("\n"),
  );
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${subject}</title>
</head>
<body style="margin:0;padding:0;background:#ffffff;">
${red.length ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeUTF8(preview)}</div>\n` : ""}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff"><tr><td align="center" style="padding:40px 24px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">

${body.join("\n\n")}

</table>
</td></tr></table>
</body>
</html>
`;
  return { subject, html };
}

function barRow(stat: HealthEmail["Functions"][number]): string {
  const cell = `${FONT}font-size:17px;line-height:24px;white-space:nowrap;color:${stat.red ? "#c4231c" : "#0f1b2d"};padding:8px 0;`;
  const width = Math.min(stat.percent ?? 0, 100);
  const part = (percent: number, color: string) =>
    percent > 0
      ? `<td width="${percent}%" height="6" bgcolor="${color}" style="height:6px;font-size:0;line-height:0;mso-line-height-rule:exactly;">&nbsp;</td>`
      : "";
  return `<tr><td width="34%" style="${cell}">${escapeUTF8(stat.label)}</td><td width="48%" style="padding:0 0 0 16px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${part(width, stat.red ? "#c4231c" : "#1b62d8")}${part(100 - width, "#edf1f6")}</tr></table></td><td width="18%" align="right" style="${cell}padding-left:16px;">${escapeUTF8(stat.value)}</td></tr>`;
}

function numbersRow(stats: HealthEmail["Users"]): string {
  const cells = [0, 1, 2].map((i) => {
    const stat = stats[i];
    if (!stat) return '<td width="33%">&nbsp;</td>';
    return `<td width="33%" valign="top" style="${FONT}font-size:15px;line-height:20px;color:#5f6d82;padding-right:8px;"><span style="font-size:30px;line-height:40px;font-weight:600;color:#0f1b2d;">${escapeUTF8(stat.value)}</span><br>${escapeUTF8(stat.label)}</td>`;
  });
  return `<tr><td colspan="3"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${cells.join("")}</tr></table></td></tr>`;
}

export async function sendHealthEmail(now = new Date()): Promise<{ date: string; jobs: string[] } | null> {
  const date = now.toLocaleDateString("en-CA", { timeZone: SCHEDULE_TIME_ZONE });

  // is there a finished health email for today, if so don't send it again
  const sent = await databasePool().query("select 1 from pgboss.job where name = $1 and state = 'completed' and output->>'date' = $2", [
    HEALTH_EMAIL,
    date,
  ]);
  if (sent.rowCount) return null;

  const email = healthEmail(await readStats());
  await sendWithResend(email.subject, email.html, date);
  resetMemory();
  const jobs = await databasePool().query("select id from jobs where apply_url is distinct from ''");
  return { date, jobs: jobs.rows.map((job) => job.id) };
}

async function sendWithResend(subject: string, html: string, date: string): Promise<void> {
  if (settings.resendApiKey === null) return console.log(`Health email, logged instead of sent: ${subject}`);
  const sent = await request(
    "https://api.resend.com/emails",
    { from: ADDRESS, to: ADDRESS, subject, html },
    {
      Authorization: `Bearer ${settings.resendApiKey}`,
      "Idempotency-Key": `health-${date}`,
    },
  );

  if (!sent.ok) throw new Error(`Resend: ${sent.reason}`); // retrying
}
