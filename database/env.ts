import path from "node:path";
import dotenv from "dotenv";

// Which project/config/env/server/.env.<name> the server, worker, scripts and tests load: local (the Docker Supabase) unless
// APP_ENV names production. Imported for its side effect before anything reads process.env or connects.
const appEnv = process.env.APP_ENV?.trim() || "local";
if (appEnv !== "local" && appEnv !== "production") throw new Error(`APP_ENV must be local or production, got "${appEnv}"`);
const envFile = path.resolve(import.meta.dirname, `../project/config/env/server/.env.${appEnv}`);

dotenv.config({ path: envFile, quiet: true });

if (appEnv === "production") {
  console.warn(
    [
      "",
      "################################################################",
      "##                                                            ##",
      "##   PRODUCTION  ·  APP_ENV=production  ·  PRODUCTION DATA    ##",
      "##                                                            ##",
      "################################################################",
      "",
    ].join("\n"),
  );
} else {
  // Outside production every connection goes to the local Supabase: a stray production URL, from the env file or the
  // shell, stops the process here, before anything connects. A URL counts as local when every host it can send pg or fetch
  // to is 127.0.0.1 or localhost: a postgres URL's ?host= overrides the authority, and one without a host falls back to
  // PGHOST, so both count; an unparsable URL isn't local.
  const remoteUrlNames = ["SUPABASE_URL", "DATABASE_URL"].filter((name) => {
    const value = process.env[name]?.trim();
    if (!value) return false;
    const url = URL.parse(value);
    if (!url) return true;
    const hosts = [url.hostname, ...url.searchParams.getAll("host")];
    if (!url.hostname) hosts.push(process.env.PGHOST ?? "");
    return !hosts.every((host) => ["127.0.0.1", "localhost"].includes(host.toLowerCase()));
  });
  if (remoteUrlNames.length > 0) {
    throw new Error(
      `Refusing to start: ${remoteUrlNames.join(" and ")} point${remoteUrlNames.length > 1 ? "" : "s"} somewhere other than 127.0.0.1 or ` +
        `localhost, and APP_ENV isn't production. Outside production only the local Supabase may be used: fix ${envFile}` +
        ` (or unset the variable in your shell), or set APP_ENV=production explicitly to use production.`,
    );
  }
}

const [geminiApiKey, geminiModel, prospleClientId, prospleClientSecret] = requireEnv(
  "GEMINI_API_KEY",
  "GEMINI_MODEL",
  "PROSPLE_CLIENT_ID",
  "PROSPLE_CLIENT_SECRET",
);

// Every tuning setting, documented in project/config/env/server/.env.example (connection and deployment settings, such
// as DATABASE_URL and CORS_ORIGINS, are read where they're used). Read once when the process starts, so a missing
// or unusable one stops the API or worker straight away instead of failing a nightly step or a user's request later.
// Plain values: a test changes one by assigning to it.
export const settings = {
  geminiApiKey,
  geminiModel,
  geminiEmbeddingModel: process.env.GEMINI_EMBEDDING_MODEL?.trim() || "gemini-embedding-2",
  geminiRequestTimeoutMs: readPositiveInteger("GEMINI_REQUEST_TIMEOUT_MS") ?? 120_000,
  geminiEmbedTextsPerMinute: readPositiveInteger("GEMINI_EMBED_TEXTS_PER_MINUTE") ?? 1_000,
  // Tier 1's 500,000 (Gemini says so in the 429), less 2% for batchTokens' estimate.
  geminiBatchEnqueuedTokens: readPositiveInteger("GEMINI_BATCH_ENQUEUED_TOKENS") ?? 490_000,
  // Paid Tier 1's binding limit is its spend limit of $10 per rolling 10 minutes: 150 parse requests a minute at
  // Flash-Lite's worst case (a 30,000 character resume, about $0.004 a request) is $6, leaving the rest for embeddings.
  geminiGenerateRequestsPerMinute: readPositiveInteger("GEMINI_GENERATE_REQUESTS_PER_MINUTE") ?? 150,
  // Every parse the worker runs at once (resumeParseConcurrency) can be in flight, with room to spare.
  geminiGenerateMaxInFlight: readPositiveInteger("GEMINI_GENERATE_MAX_IN_FLIGHT") ?? 60,
  // Resumes the worker parses at once, each a different user's: 50 people uploading together each wait only for
  // their own parse. Kept at or below geminiGenerateMaxInFlight.
  resumeParseConcurrency: readPositiveInteger("RESUME_PARSE_CONCURRENCY") ?? 50,
  // prepare-matches jobs the worker runs at once. A job's matching takes about 0.1 s of the database, which is busy from 2
  // at once; the rest overlaps their Gemini waits (with ~0.4 s embeddings, 16 jobs took 2.8 s at 4, 1.9 s at 8, 1.9 s at 12).
  prepareMatchesConcurrency: readPositiveInteger("PREPARE_MATCHES_CONCURRENCY") ?? 8,
  ingestSaveBatchSize: readPositiveInteger("INGEST_SAVE_BATCH_SIZE") ?? 50,
  // At most this many companies of one board synced at once, for a database too small for withBoardTurn's (null: no cap).
  syncConcurrencyMax: readPositiveInteger("SYNC_CONCURRENCY_MAX"),
  syncInsertBatchSize: readPositiveInteger("SYNC_INSERT_BATCH_SIZE") ?? 500,
  syncOwnHostConcurrency: readPositiveInteger("SYNC_OWN_HOST_CONCURRENCY") ?? 5,
  syncStartIntervalMs: readPositiveInteger("SYNC_START_INTERVAL_MS") ?? 1_000,
  syncJobExpireMinutes: readPositiveInteger("SYNC_JOB_EXPIRE_MINUTES") ?? 120,
  syncJobRetryDelayMinutes: readPositiveInteger("SYNC_JOB_RETRY_DELAY_MINUTES") ?? 15,
  syncJobsKeptDays: readPositiveInteger("SYNC_JOBS_KEPT_DAYS") ?? 2,
  boardRequestTimeoutMs: readPositiveInteger("BOARD_REQUEST_TIMEOUT_MS") ?? 120_000,
  boardRequestRetries: readPositiveInteger("BOARD_REQUEST_RETRIES") ?? 5,
  prospleClientId,
  prospleClientSecret,
};

// The values of required settings, in order, or an error naming every one that's unset or blank.
export function requireEnv<const Names extends readonly string[]>(...names: Names): { [K in keyof Names]: string } {
  const missing = names.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. ` +
        "Set it in project/config/env/server/.env.local or .env.production (see project/config/env/server/.env.example).",
    );
  }
  return names.map((name) => process.env[name]!.trim()) as { [K in keyof Names]: string };
}

// An optional whole-number setting: null when unset or blank, an error naming it when it isn't a positive integer.
export function readPositiveInteger(name: string): number | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${process.env[name]}"`);
  }
  return value;
}
