import { config } from "../lib/config";

const UNKNOWN_ERROR = "Something went wrong. Please try again.";

export async function request<T>(path: string, { token, headers, ...rest }: RequestInit & { token?: string | null } = {}): Promise<T> {
  const auth: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  let response: Response;
  try {
    response = await fetch(`${config.apiBase}${path}`, {
      ...rest,
      headers: { ...auth, ...(headers as Record<string, string> | undefined) },
    });
  } catch {
    throw new Error("We couldn’t reach ApplyAhead. Check your connection and try again.");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = (body as { error?: unknown } | null)?.error;
    throw new Error(typeof message === "string" ? message : UNKNOWN_ERROR, { cause: response.status });
  }
  return body as T;
}

export function jsonBody(body: unknown) {
  return { body: JSON.stringify(body), headers: { "content-type": "application/json" } };
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : UNKNOWN_ERROR;
}
