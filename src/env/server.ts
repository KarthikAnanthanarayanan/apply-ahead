import path from "node:path";
import dotenv from "dotenv";

// Which secrets/server/.env.<name> the server, worker, scripts and tests load: local (the Docker Supabase) unless
// APP_ENV names production. Imported for its side effect before anything reads process.env or connects.
const appEnv = process.env.APP_ENV?.trim() || "local";
if (appEnv !== "local" && appEnv !== "production") throw new Error(`APP_ENV must be local or production, got "${appEnv}"`);
const envFile = path.resolve(import.meta.dirname, `../../secrets/server/.env.${appEnv}`);

dotenv.config({ path: envFile, quiet: true });

if (appEnv !== "production") {
  // Outside production every connection goes to the local Supabase: a stray production URL, from the env file or the
  // shell, stops the process here, before anything connects. A URL counts as local when every host it can send pg or fetch
  // to is 127.0.0.1 or localhost: a postgres URL's ?host= overrides the authority, and one without a host falls back to
  // PGHOST, so both count; an unparsable URL isn't local.
  const remoteUrlNames = ["SUPABASE_URL", "DATABASE_URL"].filter((name) => {
    const value = process.env[name]?.trim();
    if (!value) return false;
    const hosts = hostsOf(value, process.env);
    return hosts.length === 0 || !hosts.every(isLocalHost);
  });
  if (remoteUrlNames.length > 0) {
    throw new Error(
      `Refusing to start: ${remoteUrlNames.join(" and ")} point${remoteUrlNames.length > 1 ? "" : "s"} somewhere other than 127.0.0.1 or ` +
        `localhost, and APP_ENV isn't production. Outside production only the local Supabase may be used: fix ${envFile}` +
        ` (or unset the variable in your shell), or set APP_ENV=production explicitly to use production.`,
    );
  }
} else {
  assertProductionSettings(process.env);
}

const [geminiApiKey, geminiModel, prospleClientId, prospleClientSecret] = requireEnv(
  "GEMINI_API_KEY",
  "GEMINI_MODEL",
  "PROSPLE_CLIENT_ID",
  "PROSPLE_CLIENT_SECRET",
);

// Every tuning setting, an optional one with its default (connection and deployment settings, such
// as DATABASE_URL and CORS_ORIGINS, are read where they're used). Read once when the process starts, so a missing
// or unusable one stops the API or worker straight away instead of failing a nightly step or a user's request later.
// Plain values: a test changes one by assigning to it.
export const settings = {
  geminiApiKey,
  geminiModel,
  geminiEmbeddingModel: process.env.GEMINI_EMBEDDING_MODEL?.trim() || "gemini-embedding-2",
  geminiRequestTimeoutMs: readPositiveInteger("GEMINI_REQUEST_TIMEOUT_MS") ?? 120_000,
  geminiEmbedTextsPerMinute: readPositiveInteger("GEMINI_EMBED_TEXTS_PER_MINUTE") ?? 1_000,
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
        "Set it in secrets/server/.env.local or .env.production.",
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

export function assertProductionSettings(env: Record<string, string | undefined>): void {
  const problems: string[] = [];
  for (const name of [
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_JWT_KEYS",
    "DATABASE_URL",
    "GEMINI_API_KEY",
    "GEMINI_MODEL",
    "PROSPLE_CLIENT_ID",
    "PROSPLE_CLIENT_SECRET",
  ]) {
    const value = env[name]?.trim();
    if (!value) {
      problems.push(`${name} isn't set`);
    } else if (name.endsWith("_URL")) {
      const hosts = hostsOf(value, env);
      if (!hosts.some(Boolean)) problems.push(`${name} isn't a URL with a host`);
      else if (hosts.some(isLocalHost)) problems.push(`${name} points at this machine`);
      else if (name === "SUPABASE_URL" && URL.parse(value)?.protocol !== "https:") problems.push(`${name} isn't https`);
    }
  }
  if (problems.length === 0) return;
  throw new Error(
    `Refusing to start in production: ${problems.join("; ")}. Fix secrets/server/.env.production (or the variable in your shell).`,
  );
}

function hostsOf(value: string, env: Record<string, string | undefined>): string[] {
  const url = URL.parse(value);
  if (!url) return [];
  const hosts = [url.hostname, ...url.searchParams.getAll("host")];
  if (!url.hostname) hosts.push(env.PGHOST ?? "");
  return hosts;
}

function isLocalHost(host: string): boolean {
  return ["127.0.0.1", "localhost"].includes(host.toLowerCase());
}
