import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { isTransientFailure, jobDate, request, webUrlOrNull, type JobBoard, syncConcurrency, withBoardTurn } from "../http.js";
import { fetchJobs } from "../index.js";
import { settings } from "../../../shared/env.js";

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
    assert.match((res as { reason: string }).reason, /^timed out after 15s reading the response$/);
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

describe("isTransientFailure", () => {
  it("is true for timeouts, network errors, rate limiting and server errors only", () => {
    assert.equal(isTransientFailure({ reason: "timed out after 15s" }), true);
    assert.equal(isTransientFailure({ reason: "timed out after 15s reading the response" }), true);
    assert.equal(isTransientFailure({ reason: "network error: ECONNRESET" }), true);
    assert.equal(isTransientFailure({ reason: "HTTP 429 Too Many Requests", status: 429 }), true);
    assert.equal(isTransientFailure({ reason: "HTTP 502 Bad Gateway", status: 502 }), true);
    assert.equal(isTransientFailure({ reason: "board not found (404)", status: 404 }), false);
    assert.equal(isTransientFailure({ reason: "HTTP 403 Forbidden", status: 403 }), false);
    assert.equal(isTransientFailure({ reason: "response wasn't JSON" }), false);
    assert.equal(isTransientFailure({ reason: "unexpected response shape: expected jobs" }), false);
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

describe("jobDate", () => {
  it("is the latest of the dates that parse, else null", () => {
    assert.equal(jobDate("2026-11-01T00:00:00Z", "2026-12-03", 1764547200000), "2026-12-03T00:00:00.000Z");
    assert.equal(jobDate(null, "soon", "2026-12-03"), "2026-12-03T00:00:00.000Z");
    assert.equal(jobDate(null, undefined, "soon"), null);
  });
});

const BOARDS: [JobBoard, string][] = [
  ["greenhouse", "acme"],
  ["lever", "acme"],
  ["ashby", "acme"],
  ["workday", "acme.wd3/careers"],
  ["workable", "acme"],
  ["teamtailor", "acme"],
  ["bamboohr", "acme"],
  ["smartrecruiters", "acme"],
  ["rippling", "acme"],
  ["jobadder", "acme"],
];

describe("every board's listing request", () => {
  it("is tried again after a 429, so one rate-limited response doesn't lose the company for the night", { timeout: 30_000 }, async () => {
    const asked = new Map<string, number>();
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const key = url.origin + url.pathname;
      asked.set(key, (asked.get(key) ?? 0) + 1);
      if (asked.get(key) === 1) return new Response("slow down", { status: 429 });
      return new Response("not a board", { status: 404 });
    }) as typeof fetch;
    const results = await Promise.all(BOARDS.map(([board, id]) => fetchJobs(board, id).then((res) => [board, res] as const)));
    for (const [board, res] of results) {
      assert.equal(res.ok, false);
      assert.match(res.ok ? "" : res.reason, /not found/, `${board} gave up after the 429`);
    }
  });
});

describe("syncConcurrency", () => {
  it("syncs as many of a board's companies at once as SYNC_OWN_HOST_CONCURRENCY says for boards with a host per company, at most SYNC_CONCURRENCY_MAX", () => {
    const max = settings.syncConcurrencyMax;
    settings.syncConcurrencyMax = null;
    assert.equal(syncConcurrency("workday"), 5);
    assert.equal(syncConcurrency("greenhouse"), 1);
    settings.syncConcurrencyMax = 2;
    assert.equal(syncConcurrency("workday"), 2);
    assert.equal(syncConcurrency("greenhouse"), 1);
    settings.syncConcurrencyMax = max;
  });
});

describe("withBoardTurn", () => {
  it("runs no more of a board's companies at once than syncConcurrency", async () => {
    const max = settings.syncConcurrencyMax;
    settings.syncConcurrencyMax = 1;
    const events: string[] = [];
    await Promise.all([
      withBoardTurn("bamboohr", async () => {
        events.push("acme start");
        await new Promise((resolve) => setTimeout(resolve, 1_200)); // past the next start's 1s gap
        events.push("acme end");
      }),
      withBoardTurn("bamboohr", async () => events.push("other start")),
    ]);
    settings.syncConcurrencyMax = max;
    assert.deepEqual(events, ["acme start", "acme end", "other start"]);
  });

  it("goes on to the next run on a board when one fails", async () => {
    const failed = withBoardTurn("greenhouse", async () => {
      throw new Error("boom");
    });
    const next = withBoardTurn("greenhouse", async () => "ok");
    await assert.rejects(failed, /boom/);
    assert.equal(await next, "ok");
  });
});
