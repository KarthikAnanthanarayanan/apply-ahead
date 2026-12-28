import { setTimeout as sleep } from "node:timers/promises";
import { settings } from "../../../../env/server.js";
import type { FetchFailed } from "./types.js";

// For any req
export async function request(
  url: string,
  jsonBody?: unknown,
  headers?: Record<string, string>,
): Promise<{ ok: true; body: unknown } | FetchFailed> {
  const timeoutMs = settings.boardRequestTimeoutMs;
  let res: Response;
  let challenged = false;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(url, {
        method: jsonBody === undefined ? "GET" : "POST",
        headers: {
          Accept: "application/json",
          ...(jsonBody !== undefined && { "Content-Type": "application/json" }),
          ...headers,
        },
        body: jsonBody === undefined ? undefined : JSON.stringify(jsonBody),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && err.name === "TimeoutError") return { ok: false, reason: `timed out after ${timeoutMs / 1000}s` };
      return { ok: false, reason: `network error: ${(err as Error).message}` };
    }
    challenged = res.headers.get("cf-mitigated") === "challenge";
    if ((res.status !== 429 && res.status !== 503) || challenged || attempt >= settings.boardRequestRetries) break;
    await res.body?.cancel();
    await sleep(2_000 * 2 ** attempt); // expo backoff
  }

  // An unread body holds its connection until this
  if (!res.ok) {
    await res.body?.cancel();
    const reason = challenged
      ? "HTTP 429 (Cloudflare challenge)"
      : res.status === 404
        ? "board not found (404)"
        : `HTTP ${res.status} ${res.statusText}`;
    return { ok: false, reason, status: challenged ? 429 : res.status };
  }

  // Parsing
  let bodyText: string;
  try {
    bodyText = (await res.text()).replaceAll("\0", "");
  } catch (err) {
    // The timeout covers reading the body too: a big board can run out of time mid-download.
    if (err instanceof Error && err.name === "TimeoutError")
      return { ok: false, reason: `timed out after ${timeoutMs / 1000}s reading the response` };
    return { ok: false, reason: `network error: ${(err as Error).message}` };
  }
  // "application/json", and Teamtailor's "application/feed+json" (return for HTML pages)
  if (!/json/i.test(res.headers.get("content-type") ?? "")) return { ok: true, body: bodyText };
  try {
    return {
      ok: true,
      body: JSON.parse(bodyText, (_key, value: unknown) => {
        if (typeof value === "string") return value.replaceAll("\0", "");
        if (isRecord(value) && Object.keys(value).some((key) => key.includes("\0")))
          return Object.fromEntries(Object.entries(value).map(([key, v]) => [key.replaceAll("\0", ""), v]));
        return value;
      }),
    };
  } catch (err) {
    return { ok: false, reason: `invalid JSON: ${(err as Error).message}` };
  }
}

// Check if apply URL is valid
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

// Keeps only the objects: [{ id: 1, title: "Engineer" }, "junk"] -> [{ id: 1, title: "Engineer" }]
export function records(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  return isRecord(value) ? [value] : []; // sees whether the overall is an object
}

// Check if valid input by seeing if its object as these endpoints almost always return object
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A job title as employers type it, tidied once as the job is fetched: without stars, exclamation marks and emoji, and in
// title case when it's all capitals.
const DECORATION = /[*!\p{Extended_Pictographic}\uFE0F]+/gu;
const EDGE_PUNCTUATION = /^[\s\-–—|:,/]+|[\s\-–—|:,/]+$/g;

// Sees if job id, title and job isn't hidden (just job validation)
export function validIdAndTitle(id: unknown, title: unknown, hidden = false): { id: string; title: string } | null {
  const validId = typeof id === "number" && Number.isFinite(id) ? String(id) : stringOrNull(id);
  const validTitle = tidyTitle((stringOrNull(title) ?? "").replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, " "));
  return validId && validTitle && !hidden ? { id: validId, title: validTitle } : null;
}

export function tidyTitle(title: string): string {
  const tidy = title.replace(DECORATION, " ").replace(/\s+/g, " ").replace(EDGE_PUNCTUATION, "");
  // All capitals, with a word long enough not to be an acronym ("CRA II/ SCRA" isn't shouting), goes in title case;
  // words of up to three letters stay as written ("RN", "ICU", "HR").
  const letters = tidy.replace(/[^\p{L}]/gu, "");
  if (letters !== letters.toUpperCase() || letters === letters.toLowerCase() || !/\p{L}{5,}/u.test(tidy)) return tidy || title.trim();
  return tidy.replace(/\p{L}[\p{L}']{3,}/gu, (word) => word[0] + word.slice(1).toLowerCase());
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

// The latest of these dates (timestamps, or text Date reads) given a lot of job dates
export function latestDate(...dates: unknown[]): string | null {
  const times = dates
    .flatMap((date) => (typeof date === "number" || stringOrNull(date) !== null ? new Date(date as string | number).getTime() : []))
    .filter((time) => !Number.isNaN(time));
  return times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
}

// String validation
export function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}
