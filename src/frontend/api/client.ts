import { config } from "../lib/config";

const UNKNOWN_ERROR = "Something went wrong. Please try again.";

export async function request<T>(
  path: string,
  token: string | null = null,
  method = "GET",
  body?: FormData | object,
  keepalive = false,
): Promise<T> {
  const isForm = body instanceof FormData;
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body && !isForm) headers["content-type"] = "application/json";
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
