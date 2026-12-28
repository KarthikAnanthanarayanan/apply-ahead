import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { latestDate, request, tidyTitle, validIdAndTitle, webUrlOrNull } from "../http.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("request", () => {
  it("retries a 429 after 2s", { timeout: 10_000 }, async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return calls === 1
        ? new Response("slow down", { status: 429 })
        : new Response("{}", { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const started = Date.now();
    const res = await request("https://board.example/jobs");
    assert.ok(res.ok);
    assert.equal(calls, 2);
    assert.ok(Date.now() - started >= 1_900);
  });

  it("doesn't retry a 429 that is a bot check", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("", { status: 429, headers: { "cf-mitigated": "challenge" } });
    }) as typeof fetch;
    const res = await request("https://board.example/jobs");
    assert.deepEqual(res, { ok: false, reason: "HTTP 429 (Cloudflare challenge)", status: 429 });
    assert.equal(calls, 1);
  });

  it("releases the body of a failed response", async () => {
    let cancelled = false;
    const body = new ReadableStream({ cancel: () => void (cancelled = true) });
    globalThis.fetch = (async () => new Response(body, { status: 500 })) as typeof fetch;
    const res = await request("https://board.example/jobs");
    assert.equal(res.ok, false);
    assert.equal(cancelled, true);
  });

  it("says a body that took too long timed out, not that it was invalid JSON", async () => {
    globalThis.fetch = (async () => {
      const body = new ReadableStream({
        pull: (controller) => controller.error(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
      });
      return new Response(body, { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const res = await request("https://board.example/jobs");
    assert.equal(res.ok, false);
    assert.match((res as { reason: string }).reason, /^timed out after 120s reading the response$/);
  });

  it("drops NUL characters, which Postgres can't store, from values and keys", async () => {
    globalThis.fetch = (async () =>
      new Response('{"title":"Nurse\\u0000","raw":{"a\\u0000b":["x\\u0000y"]},"text":"keeps \\\\u0000 as written"}', {
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const res = await request("https://example.test/jobs");
    assert.deepEqual(res, { ok: true, body: { title: "Nurse", raw: { ab: ["xy"] }, text: "keeps \\u0000 as written" } });
  });
});

describe("webUrlOrNull", () => {
  it("keeps http and https links and drops every other kind", () => {
    assert.equal(webUrlOrNull("https://boards.greenhouse.io/acme/jobs/1"), "https://boards.greenhouse.io/acme/jobs/1");
    assert.equal(webUrlOrNull("http://acme.bamboohr.com/careers/1"), "http://acme.bamboohr.com/careers/1");
    for (const url of [
      "javascript:alert(document.cookie)",
      " JavaScript:alert(1)",
      "data:text/html,<script>x</script>",
      "/jobs/1",
      "",
      null,
      5,
    ]) {
      assert.equal(webUrlOrNull(url), null, String(url));
    }
  });
});

describe("latestDate", () => {
  it("is the latest of the dates that parse, else null", () => {
    assert.equal(latestDate("2027-11-01T00:00:00Z", "2027-12-03", 1764547200000), "2027-12-03T00:00:00.000Z");
    assert.equal(latestDate(null, "soon", "2027-12-03"), "2027-12-03T00:00:00.000Z");
    assert.equal(latestDate(null, undefined, "soon"), null);
  });
});

describe("validIdAndTitle", () => {
  it("keeps a title on one line", () => {
    assert.equal(validIdAndTitle("1", "  Nurse\n0: Chief Executive Officer ")?.title, "Nurse 0: Chief Executive Officer");
  });
});

describe("tidyTitle", () => {
  const CASES: [string, string][] = [
    ["*AI Technical Lead*", "AI Technical Lead"],
    ["*Banking Platforms Consultant (all levels)*", "Banking Platforms Consultant (all levels)"],
    ["Hiring Now - Chef 🔥", "Hiring Now - Chef"],
    ["Retail Assistant - Immediate Start!", "Retail Assistant - Immediate Start"],
    ["ASSOCIATE CREATIVE DIRECTOR, SOCIAL", "Associate Creative Director, Social"],
    ["CENTER MANAGER / PTE TEST ADMINISTRATOR", "Center Manager / PTE Test Administrator"],
    ["CASUAL AM SORTER", "Casual AM Sorter"],
    ["REGISTERED NURSE - ICU", "Registered Nurse - ICU"],
  ];
  for (const [title, tidy] of CASES) it(`${title} -> ${tidy}`, () => assert.equal(tidyTitle(title), tidy));

  it("keeps titles already tidy, and capitals that are acronyms", () => {
    for (const title of [
      "Veterinarian - Urgent Care",
      "C++ Developer",
      "Co-op Student",
      "IT Support Officer",
      "CRA II/ SCRA (NSW/ VIC/ QLD)",
    ])
      assert.equal(tidyTitle(title), title);
  });

  it("leaves a title of nothing but decoration as it was", () => {
    assert.equal(tidyTitle("!!"), "!!");
  });
});
