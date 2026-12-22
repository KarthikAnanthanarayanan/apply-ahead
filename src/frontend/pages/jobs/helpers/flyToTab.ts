import { flushSync } from "react-dom";

const FLY_MS = 720;

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function flyToTab(card: HTMLElement, tab: string): Promise<void> {
  const target = document.querySelector<HTMLElement>(`.tabs [data-tab="${tab}"]`);
  if (!target) return;
  const from = card.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  const ghost = document.createElement("div");
  ghost.className = `${card.className} fly`;
  ghost.append(...card.cloneNode(true).childNodes);
  ghost.inert = true;
  ghost.style.cssText = `position:fixed;left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px;margin:0;z-index:65;pointer-events:none`;
  document.body.append(ghost);
  card.style.visibility = "hidden";
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const flight = ghost.animate(
    [
      { transform: "translate(0,0) scale(1)", opacity: 1, boxShadow: "0 0 0 rgba(15,23,42,0)" },
      { transform: "translate(0,-10px) scale(1.02)", opacity: 1, boxShadow: "0 18px 40px -12px rgba(15,23,42,.28)", offset: 0.18 },
      { transform: `translate(${dx}px,${dy}px) scale(0.08)`, opacity: 0.15, boxShadow: "0 0 0 rgba(15,23,42,0)" },
    ],
    { duration: FLY_MS, easing: "cubic-bezier(.55,0,.25,1)", fill: "forwards" },
  );
  await flight.finished.catch(() => undefined);
  ghost.remove();
}

export function flyFromTab(card: HTMLElement, tab: string): void {
  const source = document.querySelector<HTMLElement>(`.tabs [data-tab="${tab}"]`);
  if (!source) return;
  const from = source.getBoundingClientRect();
  const to = card.getBoundingClientRect();
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  card.animate(
    [
      { transform: `translate(${dx}px,${dy}px) scale(0.08)`, opacity: 0.15 },
      { transform: "translate(0,-6px) scale(1.01)", opacity: 1, offset: 0.82 },
      { transform: "none", opacity: 1 },
    ],
    { duration: FLY_MS, easing: "cubic-bezier(.22,1,.36,1)" },
  );
}

export function whenShown(): Promise<boolean> {
  if (document.visibilityState !== "hidden") return Promise.resolve(false);
  return new Promise((resolve) => {
    const listening = new AbortController();
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "hidden") return;
        listening.abort();
        resolve(true);
      },
      { signal: listening.signal },
    );
  });
}

export function cardOf(jobId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`article.job[data-id="${jobId.replace(/["\\]/g, "\\$&")}"]`);
}

export function closeUp(update: () => void): void {
  const before = new Map(rows().map((row) => [row.dataset.id!, row.getBoundingClientRect().top]));
  flushSync(update);
  for (const row of rows()) {
    const was = before.get(row.dataset.id!);
    if (was === undefined) continue;
    const d = was - row.getBoundingClientRect().top;
    if (Math.abs(d) > 1)
      row.animate([{ transform: `translateY(${d}px)` }, { transform: "none" }], {
        duration: 420,
        easing: "cubic-bezier(.22,1,.36,1)",
      });
  }
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("article.job[data-id]")];
}
