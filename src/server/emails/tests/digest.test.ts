import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { type Database, useDatabaseForTests } from "../../../database/client.js";
import { settings } from "../../../env/server.js";
import { sendDigests } from "../digest.js";

const lastDigest = new Date("2027-03-01T21:00:00Z"); // 8am on 2 March in Sydney
const yours = (title: string, posted_at: string, changed_at: string) => ({
  job_id: title,
  title,
  company: "Acme",
  match_score: 90,
  apply_url: "https://example.com/1",
  posted_at,
  changed_at: new Date(changed_at),
});

describe("sendDigests", () => {
  const realFetch = globalThis.fetch;
  let sent: { to: string; html: string }[] = [];
  before(() => {
    settings.resendApiKey = "test";
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ id: "1" });
    }) as typeof fetch;
  });
  after(() => {
    globalThis.fetch = realFetch;
    settings.resendApiKey = null;
    useDatabaseForTests(null);
  });

  it("leaves out the jobs the last digest could have had, keeping those posted later that day", async () => {
    const rows = [
      yours("In the last digest", "2027-03-02T00:00:00+00:00", "2027-03-01T17:00:00Z"),
      yours("Posted that afternoon", "2027-03-02T00:00:00+00:00", "2027-03-02T17:00:00Z"),
      yours("Posted since", "2027-03-04T00:00:00+00:00", "2027-03-04T17:00:00Z"),
      yours("Old but edited", "2027-02-01T00:00:00+00:00", "2027-03-04T17:00:00Z"),
    ];
    useDatabaseForTests({
      query: async (sql: string) => {
        if (sql.includes("join auth.users")) return { rows: [{ id: "u", email: "jo@example.com", name: "Jo", email_at: lastDigest }] };
        return { rows: sql.includes("from job_matches m") ? rows : [{ stale: false }] };
      },
    } as unknown as Database);
    await sendDigests();
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.to, "jo@example.com");
    const titles = rows.map((row) => row.title).filter((title) => sent[0]!.html.includes(title));
    assert.deepEqual(titles, ["Posted that afternoon", "Posted since"]);
    assert.ok(sent[0]!.html.includes("<b>2 new jobs</b>"));
  });
});
