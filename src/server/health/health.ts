import { escapeUTF8 } from "entities";
import { databasePool } from "../../database/client.js";
import { HEALTH_EMAIL, SCHEDULE_TIME_ZONE } from "../worker/queues.js";
import { readStats, resetMemory, row, sendWithResend } from "./helpers.js";

const ADDRESS = "karthik@applyahead.com.au";
const FONT = "font-family:'Segoe UI',Arial,sans-serif;";

export type Stat = { label: string; value: string; red: boolean };

export function healthEmail(sections: [string, Stat[]][]): { subject: string; html: string } {
  const red = sections.flatMap(([, stats]) => stats.filter((stat) => stat.red).map((stat) => stat.label));
  const subject = red.length ? "❌" : "✅";
  const preview = red.join(", ").replace(/, (.)/g, (_, first: string) => `, ${first.toLowerCase()}`);
  const cell = (stat: Stat, text: string, extra: string) =>
    `<td${extra ? ' align="right"' : ""} style="${FONT}font-size:15px;${extra}color:${stat.red ? "#c02418" : "#0b0b10"};padding:4px 0;">${escapeUTF8(text)}</td>`;
  const body = sections.map(([title, stats], i) =>
    [
      `<tr><td colspan="2" style="${FONT}font-size:13px;color:#5c5c5c;padding:${i ? "20px" : "0px"} 0 4px;">${escapeUTF8(title)}</td></tr>`,
      ...stats.map((stat) => `<tr>${cell(stat, stat.label, "")}${cell(stat, stat.value, "font-weight:bold;")}</tr>`),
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

export async function sendHealthEmail(send = sendWithResend, now = new Date()): Promise<{ date: string; live: number } | null> {
  if (process.env.HEALTH_EMAIL_ENABLED !== "true") return null;
  const date = now.toLocaleDateString("en-CA", { timeZone: SCHEDULE_TIME_ZONE });
  const sent = await databasePool().query("select 1 from pgboss.job where name = $1 and state = 'completed' and output->>'date' = $2", [
    HEALTH_EMAIL,
    date,
  ]);
  if (sent.rowCount) return null;
  await send({ from: ADDRESS, to: ADDRESS, ...healthEmail(await readStats(now)) }, date);
  resetMemory();
  return { date, live: (await row("select count(*)::int as live from jobs")).live };
}
