const AWAY_MS = 30 * 60_000;

export function watchAway(run: () => Promise<void>): () => void {
  let seenAt = Date.now();
  const check = () => {
    if (document.hidden) return;
    const wasAway = Date.now() - seenAt > AWAY_MS;
    seenAt = Date.now();
    if (wasAway) run().catch(() => (seenAt = 0));
  };
  const timer = setInterval(check, 60_000);
  document.addEventListener("visibilitychange", check);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
  };
}
