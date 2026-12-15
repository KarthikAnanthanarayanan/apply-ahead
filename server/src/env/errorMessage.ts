// An error's message, with its cause's when it has one ("fetch failed (getaddrinfo ENOTFOUND ...)").
export function errorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause instanceof Error ? ` (${err.cause.message})` : "";
  return `${err.message}${cause}`;
}
