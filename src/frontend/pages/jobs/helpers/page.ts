import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { errorMessage, request } from "../../../api/client";
import { readStored, writeStored } from "../../auth/helpers/storage";

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Adds a listener and returns its cleanup.
export function listen<E extends Event>(
  target: EventTarget,
  type: string,
  run: (event: E) => void,
  options?: AddEventListenerOptions,
): () => void {
  target.addEventListener(type, run as EventListener, options);
  return () => target.removeEventListener(type, run as EventListener, options);
}

// animation: not reviewed
export async function flyCard(card: HTMLElement, way: "to" | "from", tab: string): Promise<void> {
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
    { duration: 720, easing: "cubic-bezier(.55,0,.25,1)", fill: "forwards", direction: way === "to" ? "normal" : "reverse" },
  );
  await flight.finished.catch(() => undefined);
  ghost.remove();
  if (way === "from") card.style.visibility = "";
}

// A job landed in the tab SO INCREASE
export function bumpCount(tab: string): void {
  document
    .querySelector(`.tabs [data-tab="${tab}"] .tab-n`)
    ?.animate([{ transform: "scale(1)" }, { transform: "scale(1.45)" }, { transform: "scale(1)" }], {
      duration: 520,
      easing: "cubic-bezier(.34,1.56,.64,1)",
    });
}

// wait until user is back on page
export function whenShown(): Promise<boolean> {
  if (document.visibilityState !== "hidden") return Promise.resolve(false);
  return new Promise((resolve) => {
    const stop = listen(document, "visibilitychange", () => {
      if (document.visibilityState === "hidden") return;
      stop(); // there back so stop listening and resolve
      resolve(true);
    });
  });
}

export function cardOf(jobId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`article.job[data-id="${jobId.replace(/["\\]/g, "\\$&")}"]`);
}

// makes cards slide into place when one is added/removed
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

const VIEWS = ["jobs", "how", "profile", "privacy"] as const;
export type View = (typeof VIEWS)[number];

export function viewFromHash(hash: string): View {
  const name = hash.replace(/^#/, "");
  return (VIEWS as readonly string[]).includes(name) ? (name as View) : "jobs";
}

// Swaps the page with the View Transitions API: the new page dissolves in over the old one and settles (the timings
// are in app.css). Without the API, the new page fades in and rises 8px instead.
export function swapPage(update: () => void, top = 0) {
  const show = () => {
    flushSync(update);
    window.scrollTo(0, top);
  };
  if (document.startViewTransition) {
    const transition = document.startViewTransition(show);
    // A page swap started while another animates skips the first, whose promises then reject: not an error.
    transition.ready.catch(() => {});
    transition.finished.catch(() => {});
    return;
  }
  show();
  document.getElementById("view")?.animate(
    [
      { opacity: 0, transform: "translateY(8px)" },
      { opacity: 1, transform: "none" },
    ],
    { duration: 260, delay: 60, fill: "backwards", easing: "cubic-bezier(.2,.8,.2,1)" },
  );
}

// Once Add your profile has arrived, brings "Choose your resume" into view and sets it pulsing three times (app.css), so
// the next step is obvious. It takes focus too, so Enter opens the file chooser. Choosing a file stops it.
export function nudgeUpload() {
  setTimeout(() => {
    const button = document.querySelector<HTMLElement>(".welcome .upl");
    if (!button) return;
    const box = button.getBoundingClientRect();
    if (box.top < 80 || box.bottom > window.innerHeight - 24) button.scrollIntoView({ behavior: "smooth", block: "center" });
    button.querySelector("input")?.focus({ preventScroll: true });
    document.documentElement.classList.add("nudge-upload");
    const stop = listen(
      document,
      "change",
      (event) => {
        if (!(event.target as Element).closest?.(".upl")) return;
        document.documentElement.classList.remove("nudge-upload");
        stop();
      },
      { capture: true },
    );
  }, 700);
}

const AWAY_MS = 30 * 60_000;

// Runs onShown each time the tab is shown again, or onAway instead after more than 30 minutes away. A laptop that slept
// with the tab open tells the page nothing, so the time is checked every minute too.
export function watchAway(onAway: () => Promise<void>, onShown: () => void = () => {}): () => void {
  let seenAt = Date.now();
  const check = (shown: boolean) => {
    if (document.hidden) return;
    const wasAway = Date.now() - seenAt > AWAY_MS;
    seenAt = Date.now();
    if (wasAway) onAway().catch(() => (seenAt = 0));
    else if (shown) onShown();
  };
  const timer = setInterval(() => check(false), 60_000);
  const stop = listen(document, "visibilitychange", () => check(true));
  return () => {
    clearInterval(timer);
    stop();
  };
}

// Calls onSeen for each of these jobs' cards once at least half of it has been on screen for 800ms.
function watchCards(jobIds: string[], onSeen: (jobId: string) => void): () => void {
  const timers = new Map<Element, ReturnType<typeof setTimeout>>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting, intersectionRatio } of entries) {
        clearTimeout(timers.get(target));
        timers.delete(target);
        if (!isIntersecting || intersectionRatio < 0.5) continue;
        const seen = () => {
          timers.delete(target);
          observer.unobserve(target);
          onSeen((target as HTMLElement).dataset.id!);
        };
        timers.set(target, setTimeout(seen, 800));
      }
    },
    { threshold: [0, 0.5] },
  );
  for (const id of jobIds) {
    const card = cardOf(id);
    if (card) observer.observe(card);
  }
  return () => {
    observer.disconnect();
    timers.forEach((timer) => clearTimeout(timer));
  };
}

// Calls run once el is less than 600px below the screen.
export function whenNear(el: Element, run: () => void): () => void {
  const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && run(), {
    rootMargin: "600px 0px",
  });
  observer.observe(el);
  return () => observer.disconnect();
}

// Riuns the given job
export function inOrder(queues: Map<string, Promise<string | null>>, jobId: string, run: () => Promise<void>): Promise<string | null> {
  const queued = (queues.get(jobId) ?? Promise.resolve()).then(run).then(() => null, errorMessage);
  queues.set(jobId, queued);
  void queued.then(() => {
    if (queues.get(jobId) === queued) queues.delete(jobId);
  });
  return queued;
}

// Increments version for that job
export function nextVersion(versions: Map<string, number>, jobId: string): number {
  const version = (versions.get(jobId) ?? 0) + 1;
  versions.set(jobId, version);
  return version;
}

// One toast at a time so it cancels old ones and only shows the new ones, RETURNS FUNCTIONS FOR SHOWING NAD CANCELLING
export function useToast() {
  const [toast, setToast] = useState<{ text: string; leaving: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const showToast = useCallback((text: string) => {
    clearTimeout(timer.current);
    setToast({ text, leaving: false });
    timer.current = setTimeout(() => {
      setToast({ text, leaving: true });
      timer.current = setTimeout(() => setToast(null), 160);
    }, 4200);
  }, []);

  const hideToast = useCallback(() => {
    clearTimeout(timer.current);
    setToast(null);
  }, []);

  return { toast, showToast, hideToast };
}

const SEEN_KEY = "seen";

// Tells the server which of these jobs the user has looked at, each one once a session. Returns what forgets them all,
// for signing out.
export function useSeenJobs(token: string | null, watching: boolean, jobIds: string[]): () => void {
  const [seen] = useState(() => new Set(readStored<string[]>("session", SEEN_KEY)));
  const waiting = useRef<string[]>([]);
  const tokenNow = useRef(token);
  tokenNow.current = token;

  const send = useCallback(() => {
    const ids = waiting.current.splice(0);
    if (ids.length === 0 || !tokenNow.current) return;
    // keepalive lets it finish as the page goes away
    void request("/jobs/seen", tokenNow.current, "POST", { jobIds: ids }, true).catch(() => undefined);
  }, []);

  // Sends what's waiting every 15 seconds, and when the page is hidden or closed.
  useEffect(() => {
    if (!token) return;
    const timer = setInterval(send, 15_000);
    const stopHidden = listen(document, "visibilitychange", () => {
      if (document.visibilityState === "hidden") send();
    });
    const stopClosed = listen(window, "pagehide", send);
    return () => {
      clearInterval(timer);
      stopHidden();
      stopClosed();
      send();
    };
  }, [token, send]);

  // Leaving the list sends what's waiting.
  useEffect(() => {
    if (!watching) send();
  }, [watching, send]);

  const ids = jobIds.join(",");
  useEffect(() => {
    if (!token || !watching || !ids) return;
    const unseen = ids.split(",").filter((id) => !seen.has(id));
    return watchCards(unseen, (id) => {
      if (seen.has(id)) return;
      seen.add(id);
      writeStored("session", SEEN_KEY, JSON.stringify([...seen]));
      waiting.current.push(id);
    });
  }, [token, watching, ids, seen]);

  return useCallback(() => {
    seen.clear();
    writeStored("session", SEEN_KEY, null);
  }, [seen]);
}
