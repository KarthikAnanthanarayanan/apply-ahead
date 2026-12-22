import { listen, whenShown, type View } from "../../jobs/helpers/page";

// The cinematic intro: while a page's art plays, it eases in a touch closer; then it eases back out and the page scrolls
// down to its content. Once per page per session, and never once the person has scrolled, clicked or typed.
// Clicking these starts another page's intro, so they don't count as the person taking over.
const NAVIGATION = "#nav-jobs, #nav-how, #cta, #avatar, #pmenu, #home, [data-nav]";

// user: whether the person has scrolled, clicked or typed since the intro started.
export const introState = { done: new Set<string>(), active: null as string | null, user: false };

for (const type of ["wheel", "touchmove", "keydown", "pointerdown"] as const) {
  window.addEventListener(
    type,
    (event) => {
      if (type === "pointerdown" && (event.target as Element | null)?.closest?.(NAVIGATION)) return;
      introState.user = true;
    },
    { passive: true },
  );
}

export function startIntro(view: string): boolean {
  if (introState.done.has(view) || window.scrollY > 40) return false;
  introState.user = false;
  introState.active = view;
  document.getElementById("hero")?.classList.add("cine");
  return true;
}

// Ends the page's intro, if it's playing: the art zooms back out, then the page settles on its content.
export function endIntro(view: string, currentView: () => string): boolean {
  if (introState.active !== view) return false;
  introState.active = null;
  introState.done.add(view);
  document.getElementById("hero")?.classList.remove("cine");
  setTimeout(() => {
    if (introState.user || currentView() !== view) return;
    const target = document.querySelector("#view .card, #view .narrow");
    if (!target) return;
    const header = document.querySelector(".hdr")?.getBoundingClientRect().height ?? 0;
    const top = target.getBoundingClientRect().top;
    if (top + 132 <= window.innerHeight) return; // the headline is already in view
    window.scrollTo({ top: top + window.scrollY - header - 12, behavior: "smooth" });
  }, 260); // then the scroll takes about 420ms: HowPage waits for both
  return true;
}

const CLIMB_FROM = 0.04;
let climbFrame = 0;

export function placeClimber(root: HTMLElement, target: number, animate: boolean): void {
  const path = root.querySelector<SVGPathElement>("#ptrail");
  const climber = root.querySelector<SVGGElement>("#pclimber");
  if (!path || !climber) return;
  const length = path.getTotalLength();
  const stand = (k: number) => {
    const p = path.getPointAtLength(length * k);
    const q = path.getPointAtLength(Math.min(length, length * k + 3));
    const facing = q.x >= p.x ? 1 : -1;
    climber.setAttribute("transform", `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) scale(${1.7 * facing} 1.7)`);
  };
  cancelAnimationFrame(climbFrame);
  if (!animate) {
    stand(target);
    return;
  }
  const start = performance.now();
  const step = (now: number) => {
    const k = Math.min(1, (now - start) / 1500);
    const eased = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    stand(CLIMB_FROM + (target - CLIMB_FROM) * eased);
    if (k < 1) climbFrame = requestAnimationFrame(step);
  };
  stand(CLIMB_FROM);
  climbFrame = requestAnimationFrame(step);
}

// Plays the page's art once the tab is visible, with the cinematic intro on the first visit. Returns its cleanup.
export function playHero(el: HTMLElement, view: View, climb: { current: number }, viewNow: { current: View }): () => void {
  if (view === "privacy") return () => {};
  let stopped = false;
  let starting: ReturnType<typeof setTimeout> | undefined;
  let ending: ReturnType<typeof setTimeout> | undefined;
  let stopBadge = () => {};
  const currentView = () => viewNow.current;

  const endJobsIntro = () => {
    clearTimeout(ending);
    stopBadge();
    endIntro("jobs", currentView);
  };
  const play = () => {
    if (view === "profile") {
      placeClimber(el, climb.current, true);
      // the climber's walk and the rocket's launch
      if (startIntro("profile")) ending = setTimeout(() => endIntro("profile", currentView), 1700);
      return;
    }
    el.classList.remove("play");
    void el.offsetWidth;
    el.classList.add("play");
    if (!startIntro(view) || view === "how") return;
    ending = setTimeout(endJobsIntro, 3200); // in case the badge's pop never ends
    const badge = el.querySelector(".art-main .hbadge");
    if (!badge) return;
    stopBadge = listen<AnimationEvent>(badge, "animationend", (event) => {
      if (event.animationName === "pop") endJobsIntro();
    });
  };

  void whenShown().then(() => {
    if (!stopped) starting = setTimeout(play, 120);
  });
  return () => {
    stopped = true;
    clearTimeout(starting);
    clearTimeout(ending);
    stopBadge();
    // The page changed while its intro played: the art goes back to its size, and the intro can play on the next visit.
    if (introState.active !== view) return;
    introState.active = null;
    el.classList.remove("cine");
  };
}

// A press on a main button sends a soft ripple out; with a mouse, the artwork drifts a few pixels towards it.
export function followPointer(art: HTMLElement): () => void {
  const stops = [listen<PointerEvent>(document, "pointerdown", rippleOnPress, { passive: true })];
  if (window.matchMedia?.("(hover:hover) and (pointer:fine)").matches) {
    stops.push(listen<PointerEvent>(art, "pointermove", driftArt, { passive: true }));
    stops.push(listen<PointerEvent>(art, "pointerleave", settleArt));
  }
  return () => stops.forEach((stop) => stop());
}

function rippleOnPress(event: PointerEvent) {
  const button = (event.target as Element | null)?.closest?.<HTMLElement>(".choose, .apply, .cta");
  if (!button || button.classList.contains("is-busy")) return;
  const box = button.getBoundingClientRect();
  const size = Math.max(box.width, box.height) * 2.2;
  const dot = document.createElement("span");
  dot.className = "ripple";
  dot.style.cssText = `width:${size}px;height:${size}px;left:${event.clientX - box.left - size / 2}px;top:${event.clientY - box.top - size / 2}px`;
  button.appendChild(dot);
  setTimeout(() => dot.remove(), 700);
}

let driftFrame = 0;

function driftArt(event: PointerEvent) {
  const art = event.currentTarget as HTMLElement;
  if (driftFrame) return;
  const box = art.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width - 0.5;
  const y = (event.clientY - box.top) / box.height - 0.5;
  driftFrame = requestAnimationFrame(() => {
    driftFrame = 0;
    art.style.setProperty("--px", `${(x * 16).toFixed(1)}px`);
    art.style.setProperty("--py", `${(y * 8).toFixed(1)}px`);
  });
}

function settleArt(event: PointerEvent) {
  const art = event.currentTarget as HTMLElement;
  art.style.setProperty("--px", "0px");
  art.style.setProperty("--py", "0px");
}
