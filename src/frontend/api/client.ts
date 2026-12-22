const env = import.meta.env;

if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) {
  throw new Error("Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in secrets/frontend/.env.local");
}

export const config = {
  apiBase: `${env.VITE_API_URL ?? ""}/api`,
  supabaseUrl: env.VITE_SUPABASE_URL,
  supabaseKey: env.VITE_SUPABASE_ANON_KEY,
};

const UNKNOWN_ERROR = "Something went wrong. Please try again.";
const UNREACHABLE = "We couldn’t reach ApplyAhead. Check your connection and try again.";

export async function request<T>(
  path: string, // "/api/profile"
  token: string | null = null, // "eyJhbGciOiJFUzI1NiIs..." or null
  method = "GET", // "GET", "POST", "PUT", "DELETE"
  body?: FormData | object, // FormData with the resume file, or { jobId: "..." }
  keepalive = false, // finish sending this request even if a user closes page
): Promise<T> {
  const isForm = body instanceof FormData;
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body && !isForm) headers["content-type"] = "application/json"; // if its a get request that needs json to be accepted

  let response: Response;
  try {
    response = await fetch(`${config.apiBase}${path}`, {
      method,
      headers,
      body: isForm ? body : JSON.stringify(body),
      keepalive,
      signal: AbortSignal.timeout?.(isForm ? 120_000 : 30_000), // no answer by then counts as unreachable
    });
  } catch {
    throw new Error(UNREACHABLE);
  }
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = (answer as { error?: unknown } | null)?.error;
    throw new Error(typeof message === "string" ? message : UNKNOWN_ERROR, { cause: response.status });
  }
  if (answer === null && response.status !== 202 && response.status !== 204) throw new Error(UNREACHABLE);
  return answer as T;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : UNKNOWN_ERROR;
}
