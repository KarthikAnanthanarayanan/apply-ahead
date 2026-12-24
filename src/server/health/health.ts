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
  const cell = (text: string, red: boolean, extra: string) =>
    `<td${extra ? ' align="right"' : ""} style="${FONT}font-size:15px;${extra}color:${red ? "#c02418" : "#0b0b10"};padding:4px 0;">${escapeUTF8(text)}</td>`;
  const body = Object.entries(email).map(([title, stats], i) =>
    [
      `<tr><td colspan="2" style="${FONT}font-size:13px;color:#5c5c5c;padding:${i ? "20px" : "0px"} 0 4px;">${escapeUTF8(title)}</td></tr>`,
      ...stats.map((stat) => `<tr>${cell(stat.label, stat.red, "")}${cell(stat.value, stat.red, "font-weight:bold;")}</tr>`),
    ].join("\n"),
  );
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${subject}</title>
</head>
<body style="margin:0;padding:16px;background:#ffffff;">
${red.length ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeUTF8(preview)}</div>\n` : ""}<table role="presentation" width="360" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:360px;">

${body.join("\n\n")}

</table>
</body>
</html>
`;
  return { subject, html };
}

export async function sendHealthEmail(now = new Date()): Promise<{ date: string; live: number } | null> {
  if (process.env.HEALTH_EMAIL_ENABLED !== "true") return null;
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
  const jobs = await databasePool().query("select count(*)::int as live from jobs");
  return { date, live: jobs.rows[0].live };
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
