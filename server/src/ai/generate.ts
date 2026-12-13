import { setTimeout as sleep } from "node:timers/promises";
import { type GenerateContentParameters, type GenerateContentResponse, ThinkingLevel } from "@google/genai";
import {
  geminiClient,
  checkDailyQuota,
  useUpDailyQuota,
  GeminiBusyError,
  GeminiDailyQuotaError,
  GeminiRefusedError,
  retryAfterMs,
  retryDelayMs,
} from "./gemini.js";
import { settings } from "../shared/env.js";
import { z } from "zod";

// Who a request is for. key: the user (one request of theirs is sent at a time); again: a retry or a second read of a
// resume, which waits behind every first try.
export interface Requester {
  key: string;
  again?: boolean;
}

interface LineLimits {
  maxInFlight: number; // requests sent at once
  perWindow: number; // requests sent in any one window (a minute)
}

const WINDOW_MS = 60_000;

interface Waiter {
  key: string;
  start: () => void;
}

// One line for every request of a kind in this process. A request starts once fewer than maxInFlight are in flight,
// fewer than perWindow were sent in the last window, and none of its user's is in flight. Waiting first tries go
// before waiting retries; within each, users take turns (round robin), so one user's many requests can't hold back
// another's one.
export class FairLine {
  // Users with a request waiting, in turn order, each with theirs oldest first: [first tries, retries].
  private readonly waiting = [new Map<string, Waiter[]>(), new Map<string, Waiter[]>()] as const;
  private readonly busyKeys = new Set<string>();
  private readonly sent: number[] = []; // when each request in the last window started, oldest first
  private inFlight = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly limits: () => LineLimits) {}

  async run<T>(requester: Requester, request: () => Promise<T>): Promise<T> {
    await new Promise<void>((start) => {
      const queues = this.waiting[requester.again ? 1 : 0];
      const queue = queues.get(requester.key) ?? [];
      queue.push({ key: requester.key, start });
      queues.set(requester.key, queue);
      this.pump();
    });
    try {
      return await request();
    } finally {
      this.inFlight--;
      this.busyKeys.delete(requester.key);
      this.pump();
    }
  }

  // Starts every waiting request that may start now; when the window is what holds them, looks again once it moves.
  private pump(): void {
    const { maxInFlight, perWindow } = this.limits();
    for (;;) {
      if (this.inFlight >= maxInFlight) return;
      while (this.sent.length > 0 && this.sent[0]! <= Date.now() - WINDOW_MS) this.sent.shift();
      // The first waiting request whose user has none in flight: first tries before retries, users in turn.
      const queues = this.waiting.find((byKey) => [...byKey.keys()].some((key) => !this.busyKeys.has(key)));
      const key = queues && [...queues.keys()].find((key) => !this.busyKeys.has(key));
      if (!queues || key === undefined) return;
      if (this.sent.length >= perWindow) {
        if (this.timer) return;
        this.timer = setTimeout(
          () => {
            this.timer = undefined;
            this.pump();
          },
          Math.max(0, this.sent[0]! + WINDOW_MS - Date.now() + 1),
        );
        return;
      }
      const queue = queues.get(key)!;
      const waiter = queue.shift()!;
      // To the back of the turn order with whatever else they have waiting.
      queues.delete(key);
      if (queue.length > 0) queues.set(key, queue);
      this.inFlight++;
      this.busyKeys.add(waiter.key);
      this.sent.push(Date.now());
      waiter.start();
    }
  }
}

const QUICK_RETRY_MS = 1_000; // the one quick retry of a refused (429) request, when Gemini doesn't say how long to wait
const MAX_QUICK_RETRY_MS = 5_000; // a 429 asking for a longer wait goes to the fallback model straight away
const MAX_BUSY_ATTEMPTS = 4; // an overloaded model (503) is retried with backoff: 2s, 4s, 8s

// Every generation request in this process waits its turn here (fairLine.ts): at most GEMINI_GENERATE_MAX_IN_FLIGHT at
// once and GEMINI_GENERATE_REQUESTS_PER_MINUTE a minute, one per user, first tries before retries.
const line = new FairLine(() => ({ maxInFlight: settings.geminiGenerateMaxInFlight, perWindow: settings.geminiGenerateRequestsPerMinute }));

let unnamed = 0;

// Asks GEMINI_MODEL; when it refuses (429) after one quick retry, asks GEMINI_FALLBACK_MODEL with the same request.
// Throws GeminiRefusedError when every model refused, GeminiDailyQuotaError when every model's daily quota is used up.
export async function generateContent(
  params: Omit<GenerateContentParameters, "model">,
  requester: Requester = { key: `unnamed:${++unnamed}` },
): Promise<GenerateContentResponse> {
  const ai = geminiClient();
  const models = settings.geminiFallbackModel ? [settings.geminiModel, settings.geminiFallbackModel] : [settings.geminiModel];
  const refusals: Error[] = [];
  for (const [index, model] of models.entries()) {
    // On each model a 429 is retried once after a short wait, then thrown for the next model; a daily 429 is thrown at
    // once and the model skipped until its quota resets; a 503 is retried with backoff.
    try {
      let retriedQuickly = false;
      for (let attempt = 1; ; attempt++) {
        checkDailyQuota("generation", model);
        try {
          // Waiting for a retry doesn't hold a place in the line, and the retry waits behind first tries.
          return await line.run(index === 0 && attempt === 1 ? requester : { ...requester, again: true }, () =>
            ai.models.generateContent({ ...params, model }),
          );
        } catch (err) {
          if (!(err instanceof GeminiBusyError)) throw err;
          const wait = retryAfterMs(err.body);
          if (err.status === 429) {
            if (err.daily) throw useUpDailyQuota("generation", model);
            if (retriedQuickly || (wait ?? 0) > MAX_QUICK_RETRY_MS) throw err;
            retriedQuickly = true;
            await sleep(wait ?? QUICK_RETRY_MS);
            continue;
          }
          if (attempt >= MAX_BUSY_ATTEMPTS) throw err;
          await sleep(retryDelayMs(attempt, wait));
        }
      }
    } catch (err) {
      if (!(err instanceof GeminiDailyQuotaError || (err instanceof GeminiBusyError && err.status === 429))) throw err;
      refusals.push(err);
      const next = models[index + 1];
      // A daily quota is logged once, when it's used up (dailyQuota.ts).
      if (next && err instanceof GeminiBusyError) console.warn(`Gemini refused ${model} (HTTP 429), asking ${next}`);
    }
  }
  if (refusals.every((err) => err instanceof GeminiDailyQuotaError)) {
    throw new GeminiDailyQuotaError("generation", Math.min(...refusals.map((err) => (err as GeminiDailyQuotaError).resetsAt)));
  }
  throw new GeminiRefusedError(models, refusals.at(-1)!);
}

// Asks Gemini to output JSON matching whatever schema we input. The fallback model, when the first refuses, gets the
// same request and its answer the same validation.
export async function generateStructured<T extends z.ZodType>(
  schema: T,
  systemInstruction: string,
  contents: string,
  { requester }: { requester?: Requester } = {}, // whose request it is, for its place in the line (fairLine.ts)
): Promise<z.infer<T>> {
  const response = await generateContent(
    {
      contents,
      config: {
        systemInstruction,
        temperature: 0,
        seed: 7, // fixed, with temperature 0, so the same request gets the same answer
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        responseMimeType: "application/json",
        // The schema's input side, before any trimming or filtering it does.
        responseJsonSchema: z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" }),
      },
    },
    requester,
  );

  let json: unknown;
  try {
    json = JSON.parse(response.text ?? "");
  } catch {
    throw new Error(`Gemini returned invalid JSON (finish reason ${response.candidates?.[0]?.finishReason})`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`Gemini's answer failed validation: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
