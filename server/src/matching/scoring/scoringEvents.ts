import pg from "pg";
import { databasePool } from "../../../../database/client.js";
import { requireEnv } from "../../../../database/env.js";
import { errorMessage } from "../../errorMessage.js";
import { scoreMatches, type RunEvent } from "./scoreMatches.js";

// A scoring run's events reach the API (GET /jobs/stream) by Postgres NOTIFY on CHANNEL. An event names the user and
// the run (its pg-boss job), so a retry or a new run starts afresh.
const CHANNEL = "scoring";

export type ScoringEvent = { userId: string; runId: string } & (RunEvent | { kind: "done" } | { kind: "failed" });

interface Listener {
  connectionString: string;
  onEvent: (event: ScoringEvent) => void;
  client: pg.Client | null;
  stopped: boolean;
  markReady: () => void;
}

function reconnect(listener: Listener, next: pg.Client, err?: unknown) {
  if (listener.client !== next) return;
  listener.client = null;
  next.end().catch(() => {});
  if (listener.stopped) return;
  if (err) console.warn(`The scoring events connection dropped, connecting again: ${errorMessage(err)}`);
  setTimeout(() => void connect(listener), 2_000).unref();
}

// Listens on its own connection, connecting again whenever it drops. Events sent while it's away are lost: the stream
// checks pg-boss as well (api/scoringStream.ts).
export function listenForScoring(onEvent: (event: ScoringEvent) => void): { ready: Promise<void>; stop: () => Promise<void> } {
  const [connectionString] = requireEnv("DATABASE_URL");
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => (markReady = resolve));
  const listener: Listener = { connectionString, onEvent, client: null, stopped: false, markReady };
  void connect(listener);
  return {
    ready,
    stop: async () => {
      listener.stopped = true;
      const open = listener.client;
      listener.client = null;
      await open?.end().catch(() => {});
    },
  };
}

async function connect(listener: Listener) {
  if (listener.stopped) return;
  const next = new pg.Client({ connectionString: listener.connectionString });
  next.on("notification", (message) => {
    let event: ScoringEvent | null;
    try {
      event = JSON.parse(message.payload ?? "") as ScoringEvent | null;
    } catch {
      return; // not an event
    }
    if (typeof event?.userId === "string" && typeof event.runId === "string" && typeof event.kind === "string") listener.onEvent(event);
  });
  next.on("error", (err) => reconnect(listener, next, err));
  next.on("end", () => reconnect(listener, next));
  listener.client = next;
  try {
    await next.connect();
    await next.query(`listen ${CHANNEL}`);
    listener.markReady();
  } catch (err) {
    reconnect(listener, next, err);
  }
}

// Runs a user's scoring run (runId: its pg-boss job), telling the API each step, then done, or failed on its last
// attempt. It throws when the run fails, so pg-boss tries it again.
export async function scoreAndTell({
  userId,
  runId,
  lastAttempt,
  incremental = false,
}: {
  userId: string;
  runId: string;
  lastAttempt: boolean;
  incremental?: boolean;
}): Promise<void> {
  let failure: unknown = null;
  try {
    const { errors } = await scoreMatches(userId, { onEvent: (event) => notifyApi(userId, runId, event), incremental });
    if (errors.length > 0) failure = new Error(errors.join("\n"));
  } catch (err) {
    failure = err;
  }
  if (failure === null) return notifyApi(userId, runId, { kind: "done" });
  if (lastAttempt) await notifyApi(userId, runId, { kind: "failed" });
  throw failure;
}

// Sends the event to every listening API. It never throws: a run doesn't fail because nobody heard it.
async function notifyApi(userId: string, runId: string, event: RunEvent | { kind: "done" } | { kind: "failed" }) {
  const payload = JSON.stringify({ userId, runId, ...event });
  await databasePool()
    .query("select pg_notify($1, $2)", [CHANNEL, payload])
    .catch((err) => console.warn(`Telling the API about user ${userId}'s scoring failed: ${errorMessage(err)}`));
}
