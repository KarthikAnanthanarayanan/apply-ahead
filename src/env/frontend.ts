// Outside --mode production the frontend, and the e2e tests that drive it, may only talk to the local Supabase and the
// local API. The Vite config and the e2e setup call this before anything connects; it mirrors src/env/server.ts.

export function assertLocalUrls(context: string, env: Record<string, string | undefined>): void {
  const problems: string[] = [];
  for (const name of [
    "VITE_SUPABASE_URL",
    "VITE_SUPABASE_ANON_KEY",
    "VITE_API_URL",
    "API_PROXY_TARGET",
    "E2E_BASE_URL",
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
      if (!["VITE_API_URL", "API_PROXY_TARGET", "E2E_BASE_URL"].includes(name)) problems.push(`${name} isn't set`);
    } else if (name === "DATABASE_URL") {
      if (!isLocalUrl(value)) problems.push(`${name} isn't local`);
    } else if ((name.endsWith("_URL") || name === "API_PROXY_TARGET") && !isLocalUrl(value)) {
      problems.push(`${name} is ${value}`);
    }
  }
  if (problems.length === 0) return;
  throw new Error(
    `Refusing to start ${context}: ${problems.join("; ")}. Outside --mode production only 127.0.0.1 or localhost may be ` +
      "used: fix .env.local in secrets/frontend (VITE_ settings) or secrets/server (the rest), or unset the variable in your " +
      "shell. Only --mode production may use the production URL.",
  );
}

export function assertProductionUrls(env: Record<string, string | undefined>): void {
  const problems: string[] = [];
  for (const name of [
    "VITE_SUPABASE_URL",
    "VITE_SUPABASE_ANON_KEY",
    "VITE_API_URL",
    "VITE_SITE_URL",
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_JWT_KEYS",
    "DATABASE_URL",
    "CORS_ORIGINS",
    "GEMINI_API_KEY",
    "GEMINI_MODEL",
    "PROSPLE_CLIENT_ID",
    "PROSPLE_CLIENT_SECRET",
  ]) {
    const value = env[name]?.trim();
    if (!value) {
      problems.push(`${name} isn't set`);
    } else if (name === "DATABASE_URL") {
      if (!URL.parse(value)?.hostname || isLocalUrl(value)) problems.push(`${name} is local or isn't a valid URL`);
    } else if (name.endsWith("_URL") && (URL.parse(value)?.protocol !== "https:" || isLocalUrl(value))) {
      problems.push(`${name} is ${value}`);
    }
  }
  if (problems.length === 0) return;
  throw new Error(
    `Refusing to build for production: ${problems.join("; ")}. Nothing may point at this machine, and every URL but ` +
      "DATABASE_URL must be https: fix .env.production in secrets/frontend (VITE_ settings) or secrets/server (the rest), or " +
      "unset the variable in your shell.",
  );
}

export function isLocalUrl(value: string): boolean {
  try {
    return new Set(["127.0.0.1", "localhost"]).has(new URL(value.trim()).hostname.toLowerCase());
  } catch {
    return false;
  }
}
