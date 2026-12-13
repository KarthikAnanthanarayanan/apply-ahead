import { setTimeout as sleep } from "node:timers/promises";
import { errorMessage, oneLine } from "../../../shared/utils.js";
import { tidyTitle } from "../../ingest/parse/titles.js";
import { settings } from "../../../shared/env.js";

const TIMED_OUT = "timed out";
const NETWORK_ERROR = "network error";

// Sends a board request: a POST of post as JSON when given, else a GET. The body comes back parsed when it's JSON, else
// as text (JobAdder's HTML pages).
export async function request(
  url: string,
  post?: unknown,
  headers?: Record<string, string>,
): Promise<{ ok: true; body: unknown } | { ok: false; reason: string; status?: number }> {
  const timeoutMs = settings.boardRequestTimeoutMs;
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(url, {
        method: post === undefined ? "GET" : "POST",
        headers: {
          Accept: "application/json",
          ...(post !== undefined && { "Content-Type": "application/json" }),
          ...headers,
        },
        body: post === undefined ? undefined : JSON.stringify(post),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && err.name === "TimeoutError") return { ok: false, reason: `${TIMED_OUT} after ${timeoutMs / 1000}s` };
      return { ok: false, reason: `${NETWORK_ERROR}: ${errorMessage(err)}` };
    }
    if ((res.status !== 429 && res.status !== 503) || attempt >= settings.boardRequestRetries) break;
    await res.body?.cancel();
    await sleep(2_000 * 2 ** attempt); // expo backoff inc
  }

  // An unread body holds its connection until it's garbage collected.
  if (!res.ok) {
    await res.body?.cancel();
    return { ok: false, reason: res.status === 404 ? "board not found (404)" : `HTTP ${res.status} ${res.statusText}`, status: res.status };
  }
  let body: string;
  try {
    // Postgres can't store a NUL character in text or jsonb, so a job with one in any field failed to save every night.
    body = (await res.text()).replaceAll("\0", "");
  } catch (err) {
    // The timeout covers reading the body too: a big board can run out of time mid-download.
    if (err instanceof Error && err.name === "TimeoutError")
      return { ok: false, reason: `${TIMED_OUT} after ${timeoutMs / 1000}s reading the response` };
    return { ok: false, reason: `${NETWORK_ERROR}: ${errorMessage(err)}` };
  }
  // "application/json", and Teamtailor's "application/feed+json".
  if (!/json/i.test(res.headers.get("content-type") ?? "")) return { ok: true, body };
  try {
    // JSON spells a NUL "\u0000", so it's dropped from each parsed string and key.
    return {
      ok: true,
      body: JSON.parse(body, (_key, value: unknown) => {
        if (typeof value === "string") return value.replaceAll("\0", "");
        if (isRecord(value) && Object.keys(value).some((key) => key.includes("\0")))
          return Object.fromEntries(Object.entries(value).map(([key, v]) => [key.replaceAll("\0", ""), v]));
        return value;
      }),
    };
  } catch (err) {
    return { ok: false, reason: `invalid JSON: ${errorMessage(err)}` };
  }
}

// A web link, or null. A board's apply link is shown to users as a link, so a javascript: or data: one is dropped.
export function webUrlOrNull(value: unknown): string | null {
  const text = stringOrNull(value)?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? text : null;
  } catch {
    return null;
  }
}

// A failure that may well not happen again later: a timeout, a network error, rate limiting or a server error.
export function isTransientFailure(failure: { reason: string; status?: number }): boolean {
  if (failure.status !== undefined) return failure.status === 429 || failure.status >= 500;
  return failure.reason.startsWith(TIMED_OUT) || failure.reason.startsWith(NETWORK_ERROR);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The records in a list, or a single record as a list: [{...}, "x"] -> [{...}], {...} -> [{...}].
export function records(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  return isRecord(value) ? [value] : [];
}

export function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function validJob(id: unknown, title: unknown, hidden = false): { id: string; title: string } | null {
  const validId = typeof id === "number" && Number.isFinite(id) ? String(id) : stringOrNull(id);
  const validTitle = tidyTitle(oneLine(stringOrNull(title) ?? ""));
  return validId && validTitle && !hidden ? { id: validId, title: validTitle } : null;
}

// "<h3>Heading</h3>text" for each [heading, text] with text, one a line; null when none has any.
export function joinSections(sections: [unknown, unknown][]): string | null {
  const parts = sections.flatMap(([heading, value]) => {
    const text = stringOrNull(value);
    const title = stringOrNull(heading);
    return text === null ? [] : [title ? `<h3>${title}</h3>${text}` : text];
  });
  return parts.join("\n") || null;
}

export function unexpectedShape(expected: string): { ok: false; reason: string } {
  return { ok: false, reason: `unexpected response shape: expected ${expected}` };
}

export function jobDate(...dates: unknown[]): string | null {
  const times = dates.flatMap((date) => isoDateOrNull(date) ?? []).map(Date.parse);
  return times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
}

export function isoDateOrNull(value: unknown): string | null {
  if (typeof value !== "number" && stringOrNull(value) === null) return null;
  const date = new Date(value as string | number);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
