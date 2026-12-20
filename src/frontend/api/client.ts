import { config } from "../lib/config";

const UNKNOWN_ERROR = "Something went wrong. Please try again.";

export async function request<T>(
  path: string,                   // "/api/profile"
  token: string | null = null,    // "eyJhbGciOiJFUzI1NiIs..." or null
  method = "GET",                 // "GET", "POST", "PUT", "DELETE"
  body?: FormData | object,       // FormData with the resume file, or { jobId: "..." }
  keepalive = false,              // finish sending this request even if a user closes page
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
    });
  } catch {
    throw new Error("We couldn’t reach ApplyAhead. Check your connection and try again.");
  }
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = (answer as { error?: unknown } | null)?.error;
    throw new Error(typeof message === "string" ? message : UNKNOWN_ERROR, { cause: response.status });
  }
  return answer as T;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : UNKNOWN_ERROR;
}
