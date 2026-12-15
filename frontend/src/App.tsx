import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import type { Session } from "@supabase/supabase-js";
import { errorMessage, jsonBody, request } from "./api/client";
import type { Job, Stats } from "./api/jobs";
import { isMatch, type Match, type MatchCounts } from "./api/matches";
import type { SavedProfile } from "./api/profile";
import { fetchLatestResume, type ResumeStatus } from "./api/resume";
import { EventSourceParserStream } from "eventsource-parser/stream";
import { scoringEvent, SCORING_FAILED, type ScoringProgress } from "./api/scoringStream";
import { HERO_ART } from "./components/heroArt";
import { ChevronIcon, CreateProfileIcon, LogInIcon, LogoIcon, ProfileIcon, SignOutIcon, StarIcon } from "./components/Icons";
import { callbackProblem, SIGN_IN_FAILED } from "./features/auth/signIn";
import { SignInDialog, type SignInState } from "./features/auth/SignInDialog";
import { forgetSignInReturn, saveSignInReturn, takeSignInReturn, takeStashedResume } from "./features/auth/signInReturn";
import { filterKey, NO_FILTERS, passesFilters, type Filters } from "./features/jobs/filters";
import { canAnimate, cardOf, closeUp, flyFromTab, flyToTab } from "./features/jobs/flyToTab";
import { shownCards } from "./features/jobs/JobCard";
import { blankDraft, draftChanged, draftFromProfile, draftFromResume, profileFromDraft, type Draft } from "./features/profile/draft";
import { ParsingDialog, PARSING_STEPS, type ParsingState } from "./features/profile/ParsingDialog";
import { SESSION_KEY_PATTERN, loadSupabase, mayBeSignedIn, signInCallback } from "./lib/auth";
import { introState, endIntro, startIntro } from "./lib/cinematicIntro";
import { config } from "./lib/config";
import { initialsOf } from "./lib/format";
import { prefersReducedMotion, wait } from "./lib/reducedMotion";
import { viewFromHash, type View } from "./lib/router";
import { readStored, writeStored } from "./lib/storage";
import { saveVisitorClick, visitorClicks } from "./features/jobs/visitorClicks";
import { JobsPage, TABS, type Tab } from "./pages/JobsPage";

// Jobs comes with the page; the others load when first opened, or once the page has settled, so they're there in time.
const pageLoaders = {
  how: () => import("./pages/HowPage"),
  privacy: () => import("./pages/PrivacyPage"),
  add: () => import("./pages/AddProfilePage"),
  profile: () => import("./pages/ProfilePage"),
};
const HowPage = lazy(() => pageLoaders.how().then((m) => ({ default: m.HowPage })));
const PrivacyPage = lazy(() => pageLoaders.privacy().then((m) => ({ default: m.PrivacyPage })));
const AddProfilePage = lazy(() => pageLoaders.add().then((m) => ({ default: m.AddProfilePage })));
const ProfilePage = lazy(() => pageLoaders.profile().then((m) => ({ default: m.ProfilePage })));

type Dialog = ParsingState | SignInState;
// What a visitor was doing when they were asked to sign in, carried on once they have.
type PendingWork = { kind: "file"; file: File } | { kind: "basics" } | null;

const signInStart: SignInState = { kind: "signin", busy: null, error: "" };

// Swaps the page with the View Transitions API: the new page dissolves in over the old one and settles (the timings
// are in app.css). Without the API, the new page fades in and rises 8px instead.
function swapPage(update: () => void) {
  if (prefersReducedMotion()) {
    showSwapped(update);
    return;
  }
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void>; ready: Promise<void> };
  };
  if (doc.startViewTransition) {
    const transition = doc.startViewTransition(() => showSwapped(update));
    // A page swap started while another animates skips the first, whose promises then reject: not an error.
    transition.ready.catch(() => {});
    transition.finished.catch(() => {});
    return;
  }
  showSwapped(update);
  document.getElementById("view")?.animate(
    [
      { opacity: 0, transform: "translateY(8px)" },
      { opacity: 1, transform: "none" },
    ],
    {
      duration: 260,
      delay: 60,
      fill: "backwards",
      easing: "cubic-bezier(.2,.8,.2,1)",
    },
  );
}

function showSwapped(update: () => void) {
  flushSync(update);
  window.scrollTo(0, 0);
}

const CLIMB_FROM = 0.04;

function placeClimber(root: HTMLElement, target: number, animate: boolean, raf: { current: number }) {
  const path = root.querySelector<SVGPathElement>("#ptrail");
  const climber = root.querySelector<SVGGElement>("#pclimber");
  if (!path || !climber) return;
  const length = path.getTotalLength();
  cancelAnimationFrame(raf.current);
  if (!animate || prefersReducedMotion()) {
    standClimber(path, climber, length, target);
    return;
  }
  const start = performance.now();
  standClimber(path, climber, length, CLIMB_FROM);
  raf.current = requestAnimationFrame((now) => climbStep(path, climber, length, target, start, raf, now));
}

function standClimber(path: SVGPathElement, climber: SVGGElement, length: number, k: number) {
  const p = path.getPointAtLength(length * k);
  const q = path.getPointAtLength(Math.min(length, length * k + 3));
  const facing = q.x >= p.x ? 1 : -1;
  climber.setAttribute("transform", `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) scale(${1.7 * facing} 1.7)`);
}

function climbStep(
  path: SVGPathElement,
  climber: SVGGElement,
  length: number,
  target: number,
  start: number,
  raf: { current: number },
  now: number,
) {
  const k = Math.min(1, (now - start) / 1500);
  const eased = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  standClimber(path, climber, length, CLIMB_FROM + (target - CLIMB_FROM) * eased);
  if (k < 1) raf.current = requestAnimationFrame((next) => climbStep(path, climber, length, target, start, raf, next));
}

function menuEntries(menu: HTMLDivElement | null) {
  return [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
}

function focusEntry(event: KeyboardEvent, all: HTMLElement[], to: number) {
  event.preventDefault();
  all[(to + all.length) % all.length]?.focus();
}

function playHero(
  el: HTMLElement,
  view: View,
  climb: number,
  raf: { current: number },
  viewNow: { current: View },
  listening: AbortController,
) {
  if (view === "profile") {
    placeClimber(el, climb, true, raf);
    // the climber's walk and the rocket's launch
    return startIntro("profile") ? setTimeout(() => endIntro("profile", () => viewNow.current), 1700) : undefined;
  }
  if (prefersReducedMotion()) return undefined;
  el.classList.remove("play");
  void el.offsetWidth;
  el.classList.add("play");
  if (view === "how") {
    startIntro("how");
    return undefined;
  }
  if (!startIntro("jobs")) return undefined;
  const badge = el.querySelector(".art-main .hbadge");
  const ended = setTimeout(() => endJobsIntro(ended, listening, viewNow), 3200); // in case the badge's pop never ends
  badge?.addEventListener(
    "animationend",
    (event) => {
      if ((event as AnimationEvent).animationName === "pop") endJobsIntro(ended, listening, viewNow);
    },
    { signal: listening.signal },
  );
  return ended;
}

function endJobsIntro(ended: ReturnType<typeof setTimeout>, listening: AbortController, viewNow: { current: View }) {
  clearTimeout(ended);
  listening.abort();
  endIntro("jobs", () => viewNow.current);
}

// Runs once the tab is visible: at once (later false), or when it's next shown, unless the returned controller aborts.
function whenShown(run: (later: boolean) => void): AbortController | undefined {
  if (document.visibilityState !== "hidden") {
    run(false);
    return undefined;
  }
  const listening = new AbortController();
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") return;
      listening.abort();
      run(true);
    },
    { signal: listening.signal },
  );
  return listening;
}

async function followSession(
  sessionWatch: { started: boolean; stopped: boolean; subscription: { unsubscribe: () => void } | null },
  setSession: (session: Session | null) => void,
  setAuthReady: (ready: boolean) => void,
) {
  if (sessionWatch.started) return;
  sessionWatch.started = true;
  const supabase = await loadSupabase();
  if (sessionWatch.stopped) return;
  sessionWatch.subscription = supabase.auth.onAuthStateChange((_event, next) => setSession(next)).data.subscription;
  // Back from Google or Microsoft, this waits for the client to exchange the code for a session.
  const { data: stored } = await supabase.auth.getSession();
  if (sessionWatch.stopped) return;
  setSession(stored.session);
  setAuthReady(true);
}

function preloadPages() {
  Object.values(pageLoaders).forEach((load) => void load());
}

function countField(t: Tab): keyof MatchCounts {
  return t === "clicked" ? "applied" : t;
}

function nextVersion(versions: Map<string, number>, jobId: string) {
  const version = (versions.get(jobId) ?? 0) + 1;
  versions.set(jobId, version);
  return version;
}

interface JobList {
  items: (Job | Match)[];
  clickedAt: Record<string, string>; // jobId to when it was applied to, on the Applied tab
  nextCursor: string | null;
  loading: boolean;
  error: string;
  loaded: boolean; // a page has arrived
  filters: Filters; // the filters its rows passed
}

const emptyList: JobList = { items: [], clickedAt: {}, nextCursor: null, loading: false, error: "", loaded: false, filters: NO_FILTERS };

// The search rule the server uses too: every word typed is in the title or the company.
function matchesSearch(job: Job, query: string): boolean {
  const text = `${job.title} ${job.company ?? ""}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word));
}

type SaveResult = { ok: true } | { ok: false; error: string };

// "Opened Acme’s job page": where Apply went, without naming any job site.
function openedText(job: Job): string {
  const company = job.company?.trim();
  return company ? `Opened ${company}’s job page` : "Opened the job’s page";
}

const isoNow = () => new Date().toISOString();

const RETRY_MS = [1000, 2000, 4000, 8000, 8000]; // the waits before opening a dropped scoring stream again

const NO_PROGRESS: ScoringProgress = { scored: 0, total: 0, found: 0 };

const SEEN_KEY = "applyahead.seen";

export default function App() {
  const [view, setView] = useState<View>(() => viewFromHash(window.location.hash));
  // The page being shown or on its way: a page swap renders a moment later (a view transition first captures the old
  // page), and a Back or a link in that moment must compare against where it's going, not where it was.
  const viewTo = useRef(view);

  useEffect(() => {
    window.history.replaceState({ view: viewTo.current }, "", `#${viewTo.current}`);
    const listening = new AbortController();
    window.addEventListener(
      "popstate",
      () => {
        const next = viewFromHash(window.location.hash);
        if (next === viewTo.current) return;
        viewTo.current = next;
        swapPage(() => setView(next));
      },
      { signal: listening.signal },
    );
    return () => listening.abort();
  }, []);

  // Goes to a page; before runs inside the same update, so the new page renders with its state already set.
  const go = useCallback((next: View, before?: () => void) => {
    if (window.location.hash !== `#${next}`) window.history.pushState({ view: next }, "", `#${next}`);
    if (next === viewTo.current && !before) {
      window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      return;
    }
    viewTo.current = next;
    swapPage(() => {
      before?.();
      setView(next);
    });
  }, []);

  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(() => !mayBeSignedIn());
  const [toast, setToast] = useState<{ text: string; action: { label: string; run: () => void } | null; leaving: boolean } | null>(null);
  const [accountLoaded, setAccountLoaded] = useState(false);
  const [savedProfile, setSavedProfile] = useState<SavedProfile | null>(null);
  const [resume, setResume] = useState<ResumeStatus | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [draft, setDraftState] = useState<Draft>(blankDraft);
  const [savedDraft, setSavedDraft] = useState<Draft>(blankDraft); // the saved profile, to tell what's changed
  const [formError, setFormError] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dialogClosing, setDialogClosing] = useState(false);
  const [tab, setTab] = useState<Tab>("more");
  const [query, setQueryText] = useState("");
  const [searchWords, setSearchWords] = useState(""); // the keywords the lists are filtered by: the box's, once Enter is pressed
  const [filters, setFilters] = useState<Filters>(NO_FILTERS); // not saved: a reload starts with none on
  const [stats, setStats] = useState<Stats | null>(null);
  const [clickedWhileScoring, setClickedWhileScoring] = useState<Set<string>>(() => new Set()); // clicked while live scoring
  const [finished, setFinished] = useState<number | null>(null); // a scoring run just finished: the jobs in Yours
  const [restores, setRestores] = useState(0); // drafts put back after signing in: the profile page starts afresh with each

  const dialogOpener = useRef<Element | null>(null);
  const pendingWork = useRef<PendingWork>(null);
  const uploadRun = useRef(0);
  const profileSaves = useRef(0); // each save of the profile, so only the latest one's failure rolls it back
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const token = session?.access_token ?? null;
  const userId = session?.user.id ?? null;
  const signedIn = !!session;
  const ready = !!session && !!savedProfile?.profile && !reviewing;
  const readyToken = ready ? token : null; // signed in with a confirmed profile: the tabs list the user's matches
  const hasProfile = !!session && (!!savedProfile?.profile || reviewing);
  const userMetadata = session?.user.user_metadata;
  const name = (userMetadata?.full_name as string | undefined) ?? (userMetadata?.name as string | undefined) ?? "";

  // --- the header's account menu

  // "Profile ▾" when signed out, the initials when signed in. Escape closes it and returns focus; Tab or a click
  // elsewhere closes it.
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    menuEntries(menu.current)[0]?.focus();
    const listening = new AbortController();
    document.addEventListener(
      "keydown",
      (event) => {
        const all = menuEntries(menu.current);
        const at = all.indexOf(document.activeElement as HTMLElement);
        if (event.key === "Escape") {
          event.preventDefault();
          setMenuOpen(false);
          menuTrigger.current?.focus();
        } else if (event.key === "ArrowDown") focusEntry(event, all, at + 1);
        else if (event.key === "ArrowUp") focusEntry(event, all, at - 1);
        else if (event.key === "Home") focusEntry(event, all, 0);
        else if (event.key === "End") focusEntry(event, all, all.length - 1);
        else if (event.key === "Tab") setMenuOpen(false);
      },
      { signal: listening.signal },
    );
    document.addEventListener(
      "click",
      (event) => {
        if (!(event.target as Element).closest?.("#pmenu, #cta, #avatar")) setMenuOpen(false);
      },
      { capture: true, signal: listening.signal },
    );
    return () => listening.abort();
  }, [menuOpen]);

  // Signing in or out swaps the button the menu hangs from.
  useEffect(() => setMenuOpen(false), [signedIn]);

  // --- the hero art

  // Each page's art plays its intro on every visit, once the tab is visible; the first visit in a session also gets the
  // cinematic intro (lib/cinematicIntro). Why you’re ahead ends its intro itself, once its pipeline's last badge pops.
  const climb = ready ? 0.78 : hasProfile ? 0.6 : 0.42; // where the climber walks to on the profile pages
  const hero = useRef<HTMLElement>(null);
  const climbFrame = useRef(0);
  const climbNow = useRef(climb);
  climbNow.current = climb;
  const viewNow = useRef(view);
  viewNow.current = view;

  useEffect(() => {
    const el = hero.current;
    if (!el || view === "privacy") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ended: ReturnType<typeof setTimeout> | undefined;
    const badgePop = new AbortController();
    if (view === "profile") placeClimber(el, climbNow.current, false, climbFrame);
    const tabShown = whenShown(
      () => (timer = setTimeout(() => (ended = playHero(el, view, climbNow.current, climbFrame, viewNow, badgePop)), 120)),
    );
    return () => {
      clearTimeout(timer);
      clearTimeout(ended);
      badgePop.abort();
      // The page changed while its intro played: the art goes back to its size, and the intro can play on the next visit.
      if (introState.active === view) {
        introState.active = null;
        el.classList.remove("cine");
      }
      tabShown?.abort();
    };
  }, [view]);

  // The profile was confirmed while the page was open: the climber steps to the new point.
  useEffect(() => {
    if (view === "profile" && hero.current) placeClimber(hero.current, climb, false, climbFrame);
  }, [climb, view]);

  useEffect(() => () => cancelAnimationFrame(climbFrame.current), []);

  // --- the dialog box

  // Focus moves into it as it opens, and again when it changes to another dialog.
  const dialogBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = dialogBox.current;
    if (root) (root.querySelector<HTMLElement>("[data-autofocus]") ?? root).focus({ preventScroll: true });
  }, [dialog?.kind]);

  // The signed-in session, if any. A visitor with nothing stored is known to be signed out at once, without loading the
  // Supabase client; it loads when a session may exist, or when one appears from signing in on another tab.
  useEffect(() => {
    const sessionWatch = { started: false, stopped: false, subscription: null as { unsubscribe: () => void } | null };
    if (mayBeSignedIn()) void followSession(sessionWatch, setSession, setAuthReady);
    const listening = new AbortController();
    window.addEventListener(
      "storage",
      (event) => {
        if (event.key && SESSION_KEY_PATTERN.test(event.key) && event.newValue) void followSession(sessionWatch, setSession, setAuthReady);
      },
      { signal: listening.signal },
    );
    return () => {
      sessionWatch.stopped = true;
      sessionWatch.subscription?.unsubscribe();
      listening.abort();
    };
  }, []);

  // One toast at a time: it rises in, and fades out before it goes.
  const hideToast = useCallback(() => {
    clearTimeout(toastTimer.current);
    if (prefersReducedMotion()) {
      setToast(null);
      return;
    }
    setToast((t) => (t ? { ...t, leaving: true } : t));
    toastTimer.current = setTimeout(() => setToast(null), 160);
  }, []);
  // With an action it stays long enough to read it and reach Undo.
  const showToast = useCallback(
    (text: string, action: { label: string; run: () => void } | null = null) => {
      clearTimeout(toastTimer.current);
      setToast({ text, action, leaving: false });
      toastTimer.current = setTimeout(hideToast, action ? 6000 : 4200);
    },
    [hideToast],
  );

  useEffect(() => {
    request<Stats>("/stats").then(setStats, () => setStats(null));
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      if ("requestIdleCallback" in window) requestIdleCallback(preloadPages);
      else preloadPages();
    }, 4000);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const page = {
      jobs: "Jobs",
      how: "Why you’re ahead",
      profile: hasProfile ? "Your profile" : "Add your profile",
      privacy: "Privacy Policy",
    }[view];
    document.title = `${page} · ApplyAhead`;
  }, [view, hasProfile]);

  useEffect(() => setTab(ready ? "yours" : "more"), [ready]);

  // The search runs on Enter, not as the user types; emptying the box shows the tab's own rows again.
  const search = useMemo(
    () => ({
      query,
      words: searchWords,
      setQuery: (text: string) => {
        setQueryText(text);
        if (!text.trim()) setSearchWords("");
      },
      runNow: () => setSearchWords(query.trim()),
      clear: () => {
        setQueryText("");
        setSearchWords("");
      },
    }),
    [query, searchWords],
  );

  // --- the job lists

  // Every tab's list for each set of filters and words (and their counts), kept in memory once loaded, so switching back
  // is instant. Counts are keyed by the filters and words: `${filtersKey}|${words}`.
  const listOwner = ready && token ? `u:${userId ?? ""}` : "v";
  const filtersKey = filterKey(filters);
  const [lists, setLists] = useState<Record<string, JobList>>({});
  const [matchCounts, setMatchCounts] = useState<Record<string, { counts: MatchCounts; filters: Filters; words: string }>>({});
  const [feedTotals, setFeedTotals] = useState<Record<string, number>>({});
  const [visitorApplied, setVisitorApplied] = useState(() => visitorClicks().length);
  const loadRuns = useRef<Record<string, number>>({});
  const listContext = useRef({ who: listOwner, token: readyToken, filters, fkey: filtersKey });
  listContext.current = { who: listOwner, token: readyToken, filters, fkey: filtersKey };
  const listsRef = useRef(lists);
  listsRef.current = lists;

  // Signing in or out starts every list afresh.
  const [listsWho, setListsWho] = useState(listOwner);
  if (listsWho !== listOwner) {
    setListsWho(listOwner);
    setLists({});
    setMatchCounts({});
  }

  const keyOf = useCallback((t: Tab) => `${listContext.current.who}|${t}|${listContext.current.fkey}|`, []);

  // keep: the rows already shown stay up until the new ones are in
  const loadList = useCallback(async (t: Tab, words: string, cursor: string | null, keep = false) => {
    const { who: owner, token: auth, filters: listFilters, fkey: listFiltersKey } = listContext.current;
    const key = `${owner}|${t}|${listFiltersKey}|${words}`;
    const run = (loadRuns.current[key] = (loadRuns.current[key] ?? 0) + 1);
    setLists((ls) => {
      const was = ls[key] ?? emptyList;
      return { ...ls, [key]: { ...(cursor || keep ? was : emptyList), loading: true, error: "", filters: listFilters } };
    });
    try {
      // A visitor's More roles is the public feed, newest first, without the jobs they've applied to; their Applied is
      // kept on their device; Yours needs a profile, so it has nothing to load. A user's tabs are their matches.
      const params = new URLSearchParams();
      if (words) params.set("q", words);
      if (cursor) params.set("cursor", cursor);
      // The filters, as the server reads them (server/src/jobBoards/feed/listFeed.ts).
      for (const code of listFilters.where) params.append("state", code);
      for (const mode of listFilters.mode) params.append("mode", mode);
      for (const type of listFilters.type) params.append("type", type);
      // A user's every tab answers with all three tabs' counts for the words and filters; the visitor feed with its total.
      let page: Pick<JobList, "items" | "clickedAt" | "nextCursor"> & { counts?: MatchCounts; total?: number };
      if (auth && t === "more") {
        // Every other open job, newest first, unscored.
        const others = await request<{ jobs: Job[]; nextCursor: string | null; counts: MatchCounts }>(`/jobs/more?${params}`, {
          token: auth,
        });
        page = { items: others.jobs, clickedAt: {}, nextCursor: others.nextCursor, counts: others.counts };
      } else if (auth) {
        // Yours: every job scored 30+, topped up to 250, best first; Applied: newest applied first.
        const tabPath = t === "clicked" ? "/jobs/applied" : "/jobs/yours";
        const mine = await request<{ matches: Match[]; nextCursor: string | null; counts: MatchCounts }>(`${tabPath}?${params}`, {
          token: auth,
        });
        const clickedAt = Object.fromEntries(mine.matches.flatMap((m) => (m.appliedAt ? [[m.jobId, m.appliedAt]] : [])));
        page = { items: mine.matches, clickedAt, nextCursor: mine.nextCursor, counts: mine.counts };
      } else if (t === "yours") page = { items: [], clickedAt: {}, nextCursor: null };
      else if (t === "clicked") {
        const clicks = visitorClicks().filter(({ job }) => matchesSearch(job, words) && passesFilters(job, listFilters));
        page = { items: clicks.map((c) => c.job), clickedAt: Object.fromEntries(clicks.map((c) => [c.job.jobId, c.at])), nextCursor: null };
      } else {
        const feed = await request<{ jobs: Job[]; nextCursor: string | null; total: number }>(`/jobs/more?${params}`);
        const applied = new Set(visitorClicks().map(({ job }) => job.jobId));
        page = {
          items: feed.jobs.filter((job) => !applied.has(job.jobId)),
          clickedAt: {},
          nextCursor: feed.nextCursor,
          total: feed.total,
        };
      }
      if (loadRuns.current[key] !== run || listContext.current.who !== owner) return;
      setLists((ls) => {
        const was = ls[key] ?? emptyList;
        const earlier = cursor ? was.items : [];
        const known = new Set(earlier.map((item) => item.jobId));
        const next: JobList = {
          items: [...earlier, ...page.items.filter((item) => !known.has(item.jobId))],
          clickedAt: { ...(cursor ? was.clickedAt : {}), ...page.clickedAt },
          nextCursor: page.nextCursor,
          loading: false,
          error: "",
          loaded: true,
          filters: listFilters,
        };
        return { ...ls, [key]: next };
      });
      const { counts, total } = page;
      const countsKey = `${listFiltersKey}|${words}`;
      if (counts) setMatchCounts((c) => ({ ...c, [countsKey]: { counts, filters: listFilters, words } }));
      if (total !== undefined) setFeedTotals((totals) => ({ ...totals, [countsKey]: total }));
    } catch (err) {
      if (loadRuns.current[key] !== run || listContext.current.who !== owner) return;
      setLists((ls) => ({ ...ls, [key]: { ...(ls[key] ?? emptyList), loading: false, error: errorMessage(err) } }));
    }
  }, []);

  const tabKey = `${listOwner}|${tab}|${filtersKey}|`;
  const tabRows = lists[tabKey];
  const searchRows = searchWords ? lists[`${tabKey}${searchWords}`] : undefined;
  const unfiltered = lists[`${listOwner}|${tab}|${filterKey(NO_FILTERS)}|`];

  // The tab's own rows, then the server's rows for the words typed.
  useEffect(() => {
    if (!accountLoaded || listsWho !== listOwner) return;
    if (!lists[tabKey]) void loadList(tab, "", null);
    if (searchWords && !lists[`${tabKey}${searchWords}`]) void loadList(tab, searchWords, null);
  }, [accountLoaded, listsWho, listOwner, tab, tabKey, searchWords, lists, loadList]);

  // Once the tab shown has its rows, the other tabs load, so switching to them is instant.
  const baseLoaded = !!tabRows?.loaded;
  useEffect(() => {
    if (!accountLoaded || !baseLoaded) return;
    const timer = setTimeout(() => {
      for (const other of TABS) if (!listsRef.current[keyOf(other)]) void loadList(other, "", null);
    }, 300);
    return () => clearTimeout(timer);
  }, [accountLoaded, baseLoaded, listOwner, filtersKey, keyOf, loadList]);

  // What the tab shows: its rows; with words searched, the server's answer for them once it's in, and until then the rows
  // already here that match. Filters just turned on show the tab's unfiltered rows that pass them until theirs are in.
  const shownList = useMemo<JobList & { key: string }>(() => {
    if (searchRows?.loaded) return { ...searchRows, key: `${tabKey}${searchWords}` };
    const fallback = !tabRows?.loaded && !!unfiltered?.loaded && unfiltered !== tabRows;
    if (!searchWords && !fallback) return { ...(tabRows ?? { ...emptyList, loading: true }), key: tabKey };
    const from = fallback ? unfiltered : (tabRows ?? emptyList);
    const complete = !fallback && from.loaded && !from.nextCursor;
    return {
      ...from,
      items: from.items.filter((job) => matchesSearch(job, searchWords) && passesFilters(job, filters)),
      nextCursor: null,
      loading: !complete && !tabRows?.error,
      error: fallback ? (tabRows?.error ?? "") : "",
      key: `${tabKey}${searchWords}`,
    };
  }, [searchWords, tabRows, searchRows, unfiltered, filters, tabKey]);

  // Until the counts for new filters or words are in, the tabs keep the last ones.
  const lastCounts = useRef<Record<Tab, number> | null>(null);
  const tabCounts = useMemo<Record<Tab, number> | null>(() => {
    if (listOwner !== "v") {
      const mine = matchCounts[`${filtersKey}|${searchWords}`]?.counts;
      return mine ? { yours: mine.yours, more: mine.more, clicked: mine.applied } : lastCounts.current;
    }
    const applied =
      visitorApplied && visitorClicks().filter(({ job }) => passesFilters(job, filters) && matchesSearch(job, searchWords)).length;
    const total = feedTotals[`${filtersKey}|${searchWords}`];
    return { yours: 0, more: total === undefined ? (lastCounts.current?.more ?? 0) : Math.max(0, total - applied), clicked: applied };
  }, [listOwner, filtersKey, filters, searchWords, matchCounts, feedTotals, visitorApplied]);
  lastCounts.current = tabCounts;

  const showingTabRows = shownList.key === tabKey; // the list shown is the tab's own rows, not the server's for the words typed
  const retry = useCallback(() => {
    const shown = showingTabRows ? tabRows : searchRows;
    void loadList(tab, showingTabRows ? "" : searchWords, shown?.items.length ? shown.nextCursor : null);
  }, [showingTabRows, tabRows, searchRows, tab, searchWords, loadList]);

  // Scores changed: every tab loads again, its rows staying up meanwhile. Resolves once the tab shown is in.
  const refresh = useCallback(async () => {
    const kept = new Set(TABS.map((t) => keyOf(t)));
    setLists((ls) => Object.fromEntries(Object.entries(ls).filter(([key]) => kept.has(key))));
    const keptCounts = `${listContext.current.fkey}|`;
    setMatchCounts((c) => (c[keptCounts] ? { [keptCounts]: c[keptCounts] } : {}));
    await Promise.all(TABS.map((t) => loadList(t, "", null, true)));
  }, [keyOf, loadList]);

  // Takes a job out of a tab's lists.
  const removeJob = useCallback((t: Tab, jobId: string) => {
    const prefix = `${listContext.current.who}|${t}|`;
    setLists((ls) =>
      Object.fromEntries(
        Object.entries(ls).map(([key, l]) =>
          key.startsWith(prefix) ? [key, { ...l, items: l.items.filter((item) => item.jobId !== jobId) }] : [key, l],
        ),
      ),
    );
  }, []);

  // Puts a job into a tab's loaded lists whose words and filters it passes, where it belongs among the rows already there.
  const insertJob = useCallback((t: Tab, job: Job | Match, appliedAt?: string) => {
    const prefix = `${listContext.current.who}|${t}|`;
    setLists((ls) =>
      Object.fromEntries(
        Object.entries(ls).map(([key, l]) => {
          const words = key.slice(key.lastIndexOf("|") + 1);
          if (!key.startsWith(prefix) || !l.loaded || (words && !matchesSearch(job, words)) || !passesFilters(job, l.filters))
            return [key, l];
          const rest = l.items.filter((item) => item.jobId !== job.jobId);
          // Where it goes: Yours by score then job id (as the server orders it), More roles newest first, Applied at the top.
          const after = rest.findIndex((other) =>
            t === "yours" && isMatch(job) && isMatch(other)
              ? other.matchScore < job.matchScore || (other.matchScore === job.matchScore && other.jobId < job.jobId)
              : other.postedAt < job.postedAt,
          );
          const at = t === "clicked" ? 0 : after === -1 ? rest.length : after;
          if (at === rest.length && l.nextCursor) return [key, { ...l, items: rest }]; // it belongs on a page not loaded yet
          const clickedAt = appliedAt ? { ...l.clickedAt, [job.jobId]: appliedAt } : l.clickedAt;
          return [key, { ...l, items: [...rest.slice(0, at), job, ...rest.slice(at)], clickedAt }];
        }),
      ),
    );
  }, []);

  // A job moved between tabs: their counts follow, for every set of filters it passes.
  const moveCount = useCallback((from: Tab, to: Tab, job: Job | Match) => {
    if (listContext.current.who === "v") {
      if (to === "clicked") setVisitorApplied((n) => n + 1);
      if (from === "clicked") setVisitorApplied((n) => Math.max(0, n - 1));
      return;
    }
    setMatchCounts((all) =>
      Object.fromEntries(
        Object.entries(all).map(([key, { counts: c, filters: on, words }]) => [
          key,
          passesFilters(job, on) && matchesSearch(job, words)
            ? {
                counts: { ...c, [countField(from)]: Math.max(0, c[countField(from)] - 1), [countField(to)]: c[countField(to)] + 1 },
                filters: on,
                words,
              }
            : { counts: c, filters: on, words },
        ]),
      ),
    );
  }, []);

  const [settling, setSettling] = useState(false); // a run has ended: its rows stay up until Yours has loaded again
  // A run has ended: every tab loads again, its rows staying up meanwhile.
  const settle = useCallback(() => {
    setSettling(true);
    setSavedProfile((s) => s && { ...s, scoring: false });
    void refresh().then(() => {
      setClickedWhileScoring(new Set());
      setSettling(false);
    });
  }, [refresh]);

  // --- live scoring

  // A scoring run, live (GET /jobs/stream): matches queue best first and are released a few at a time, so the first
  // screen's cards come in one by one. A dropped connection is opened again; the server resends what's saved so far.
  const [scoringRunning, setScoringRunning] = useState(false);
  // fresh: a new profile's matches, shown only as they're released; resume: a run already going when the page opened
  // (or a profile changed), whose new matches join the list already loaded
  const [scoringMode, setScoringMode] = useState<"fresh" | "resume">("fresh");
  const [released, setReleased] = useState<Match[]>([]);
  const [progress, setProgress] = useState<ScoringProgress>(NO_PROGRESS);
  const [scoringRuns, setScoringRuns] = useState(0);
  const scoringQueue = useRef<Match[]>([]);
  const releasedCount = useRef(0); // cards released this run
  const scoringKnown = useRef<Set<string>>(new Set());
  const scoringDone = useRef<MatchCounts | null>(null);
  const scoringGate = useRef<Promise<unknown>>(Promise.resolve()); // the stream opens once this has passed

  const finishScoring = useCallback(
    (counts: MatchCounts) => {
      settle();
      setFinished(counts.yours);
      // The matches count, for How.
      if (token) request<SavedProfile>("/profile", { token }).then(setSavedProfile, () => undefined);
      void import("./lib/celebrate").then((m) => m.celebrate());
    },
    [settle, token],
  );

  const failScoring = useCallback(
    (error: string) => {
      scoringQueue.current = [];
      scoringDone.current = null;
      setScoringRunning(false);
      settle();
      showToast(error);
    },
    [settle, showToast],
  );

  // The stream, opened again (after a growing wait) each time it drops, until the run ends or is stopped.
  useEffect(() => {
    if (!scoringRunning || !token) return;
    const controller = new AbortController();
    const { signal } = controller;
    let heard = 0;
    void (async () => {
      try {
        await scoringGate.current;
      } catch {
        return; // the profile wasn't saved: no run to follow
      }
      let tries = 0;
      while (!signal.aborted) {
        const before = heard;
        // fetch, not EventSource, so the request can carry the Authorization header. A 4xx ends the run with its
        // sentence; a lost connection (or a 5xx) is opened again.
        const res = await fetch(`${config.apiBase}/jobs/stream`, {
          headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
          cache: "no-store",
          signal,
        }).catch(() => null);
        if (res && res.status >= 400 && res.status < 500) {
          const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
          if (!signal.aborted) failScoring(typeof body?.error === "string" ? body.error : SCORING_FAILED);
          return;
        }
        if (res?.ok && res.body) {
          const reader = res.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream()).getReader();
          const reading = new AbortController();
          signal.addEventListener("abort", () => void reader.cancel().catch(() => undefined), { signal: reading.signal });
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done || signal.aborted) break;
              const event = scoringEvent(value);
              if (!event) continue;
              heard++;
              if (event.type === "progress") setProgress({ scored: event.scored, total: event.total, found: event.found });
              else if (event.type === "matches") {
                const fresh = event.matches.filter((m) => !scoringKnown.current.has(m.jobId));
                for (const m of fresh) scoringKnown.current.add(m.jobId);
                scoringQueue.current = [...scoringQueue.current, ...fresh].sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0));
              } else if (event.type === "done") scoringDone.current = event.counts;
              else failScoring(event.error);
              if (event.type === "done" || event.type === "failed") {
                void reader.cancel().catch(() => undefined);
                return;
              }
            }
          } catch {
            // dropped: opened again below
          } finally {
            reading.abort();
          }
        }
        if (signal.aborted) return;
        tries = heard > before ? 0 : tries + 1;
        if (tries >= RETRY_MS.length) {
          failScoring("We lost touch with your scoring run. Your matches will be here when you come back.");
          return;
        }
        await wait(RETRY_MS[tries]!);
      }
    })();
    return () => controller.abort();
  }, [scoringRunning, token, scoringRuns, failScoring]);

  // Releases the next card each tick; once the run is done and every card is out, scoring's over.
  useEffect(() => {
    if (!scoringRunning) return;
    const timer = setInterval(
      () => {
        if (scoringQueue.current.length) {
          const room = 30 - releasedCount.current; // the cards a page shows first: once they're out, the rest (below them) go at once
          // A long queue goes out a few cards a tick, so the first screen fills within a few ticks
          const count =
            prefersReducedMotion() || room <= 0 ? scoringQueue.current.length : Math.min(room, Math.ceil(scoringQueue.current.length / 30));
          const next = scoringQueue.current.splice(0, count);
          releasedCount.current += next.length;
          setReleased((r) => [...r, ...next]);
          return;
        }
        const counts = scoringDone.current;
        if (!counts) return;
        scoringDone.current = null;
        setScoringRunning(false);
        finishScoring(counts);
      },
      prefersReducedMotion() ? 16 : 90,
    ); // a tick every 90ms, so the cards arrive a few at a time
    return () => clearInterval(timer);
  }, [scoringRunning, finishScoring]);

  // after: the save the run waits for (the stream opens once it's in).
  const beginScoring = useCallback((next: "fresh" | "resume", after: Promise<unknown> = Promise.resolve()) => {
    scoringQueue.current = [];
    releasedCount.current = 0;
    scoringKnown.current = new Set();
    scoringDone.current = null;
    scoringGate.current = after;
    setScoringMode(next);
    setReleased([]);
    setProgress(NO_PROGRESS);
    setScoringRunning(true);
    setScoringRuns((n) => n + 1);
  }, []);

  const stopScoring = useCallback(() => {
    scoringQueue.current = [];
    scoringDone.current = null;
    setScoringRunning(false);
    setReleased([]);
    setProgress(NO_PROGRESS);
  }, []);

  useEffect(() => {
    if (finished === null) return;
    const timer = setTimeout(() => setFinished(null), 5200); // the banner's fade (app.css) takes 5s
    return () => clearTimeout(timer);
  }, [finished]);

  // --- Apply and Move back

  // Every move shows at once; its request runs behind it, one job's requests in order. When one fails and nothing has
  // moved the job since, the job goes back where it was and the toast says why.
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const flyingJobs = useRef(new Set<string>()); // flying, or waiting for the user to come back before it flies
  const moveVersions = useRef(new Map<string, number>()); // each job's latest move
  const saveQueues = useRef(new Map<string, Promise<SaveResult>>()); // each job's requests, in order

  const saveApplied = useCallback(
    (job: Job | Match, applied: boolean): Promise<SaveResult> => {
      if (!readyToken) {
        saveVisitorClick(job, applied ? isoNow() : null);
        return Promise.resolve({ ok: true });
      }
      const before = saveQueues.current.get(job.jobId) ?? Promise.resolve<SaveResult>({ ok: true });
      const queued = before
        .then(() => request(`/jobs/${encodeURIComponent(job.jobId)}/applied`, { method: applied ? "POST" : "DELETE", token: readyToken }))
        .then(
          (): SaveResult => ({ ok: true }),
          (err: unknown): SaveResult => ({ ok: false, error: errorMessage(err) }),
        );
      saveQueues.current.set(job.jobId, queued);
      void queued.then(() => {
        if (saveQueues.current.get(job.jobId) === queued) saveQueues.current.delete(job.jobId);
      });
      return queued;
    },
    [readyToken],
  );

  // Rows clicked while live scoring are kept out of the arriving matches too.
  const moveJob = useCallback(
    (job: Job | Match, from: Tab, to: Tab, appliedAt?: string) => {
      removeJob(from, job.jobId);
      insertJob(to, job, appliedAt);
      moveCount(from, to, job);
      setClickedWhileScoring((s) => {
        const next = new Set(s);
        if (to === "clicked") next.add(job.jobId);
        else next.delete(job.jobId);
        return next;
      });
    },
    [removeJob, insertJob, moveCount],
  );

  // A request failed: the job goes from the tab it was moved to (went) back to the one it came from (back), unless it
  // has been moved again since. A card on screen flies to its old tab; a card coming back glides in from where it went.
  const rollBack = useCallback(
    async (job: Job | Match, version: number, error: string, went: Tab, back: Tab, appliedAt?: string) => {
      if (moveVersions.current.get(job.jobId) !== version) return;
      showToast(error);
      const shown = cardOf(job.jobId);
      if (shown) {
        flyingJobs.current.add(job.jobId);
        await flyToTab(shown, back);
        flyingJobs.current.delete(job.jobId);
        if (moveVersions.current.get(job.jobId) !== version) {
          shown.style.visibility = "";
          return;
        }
      }
      closeUp(() => moveJob(job, went, back, appliedAt));
      const returned = shown ? null : cardOf(job.jobId);
      if (returned) flyFromTab(returned, went);
    },
    [moveJob, showToast],
  );

  // Undo, from Apply's toast: the job returns to the tab it left, gliding back in.
  const undo = useCallback(
    async (job: Job | Match, from: Tab, appliedAt: string) => {
      const version = nextVersion(moveVersions.current, job.jobId);
      const saving = saveApplied(job, false);
      closeUp(() => moveJob(job, "clicked", from));
      const card = cardOf(job.jobId);
      if (card) flyFromTab(card, "clicked");
      const result = await saving;
      if (!result.ok) await rollBack(job, version, result.error, from, "clicked", appliedAt);
    },
    [saveApplied, moveJob, rollBack],
  );

  const moveToApplied = useCallback(
    async (job: Job | Match, card: HTMLElement | null) => {
      const from: Tab = isMatch(job) ? "yours" : "more";
      const version = nextVersion(moveVersions.current, job.jobId);
      const appliedAt = isoNow();
      flyingJobs.current.add(job.jobId);
      const saving = saveApplied(job, true);
      // The card flies once the user can see this page: at once when Apply's tab opened behind it (a Cmd, Ctrl or middle
      // click), or 350ms after they come back from it. 150ms is long enough for the browser to have moved to that tab.
      await new Promise<void>((resolve) => setTimeout(() => whenShown((later) => (later ? setTimeout(resolve, 350) : resolve())), 150));
      if (card) await flyToTab(card, "clicked");
      flyingJobs.current.delete(job.jobId);
      closeUp(() => moveJob(job, from, "clicked", appliedAt));
      // The count on the Applied tab bumps.
      const count = document.querySelector('.tabs [data-tab="clicked"] .tab-n');
      if (canAnimate(count))
        count.animate([{ transform: "scale(1)" }, { transform: "scale(1.45)" }, { transform: "scale(1)" }], {
          duration: 520,
          easing: "cubic-bezier(.34,1.56,.64,1)",
        });
      showToast(`${openedText(job)}. Saved to Applied.`, { label: "Undo", run: () => void undo(job, from, appliedAt) });
      const result = await saving;
      if (!result.ok) await rollBack(job, version, result.error, "clicked", from);
    },
    [saveApplied, moveJob, showToast, undo, rollBack],
  );

  // Runs in Apply's click (or middle click): the link opens the job's page whatever happens here. On Applied it only
  // opens the page again.
  const applyToJob = useCallback(
    (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => {
      if (tab === "clicked") {
        showToast(`${openedText(job)} again.`);
        return;
      }
      if (leaving.has(job.jobId) || flyingJobs.current.has(job.jobId)) return;
      void moveToApplied(job, event.currentTarget.closest<HTMLElement>("article.job"));
    },
    [tab, leaving, moveToApplied, showToast],
  );

  // Move back: the card slides out of Applied and the job is back in its tab straight away.
  const moveBack = useCallback(
    async (job: Job | Match, appliedAt: string | null) => {
      if (tab !== "clicked" || leaving.has(job.jobId) || flyingJobs.current.has(job.jobId)) return;
      const to: Tab = isMatch(job) ? "yours" : "more";
      const version = nextVersion(moveVersions.current, job.jobId);
      const saving = saveApplied(job, false);
      setLeaving((s) => new Set(s).add(job.jobId));
      if (!prefersReducedMotion()) await wait(200);
      setLeaving((s) => {
        const next = new Set(s);
        next.delete(job.jobId);
        return next;
      });
      closeUp(() => moveJob(job, "clicked", to));
      showToast("Moved back to your jobs.");
      const result = await saving;
      if (!result.ok) await rollBack(job, version, result.error, to, "clicked", appliedAt ?? isoNow());
    },
    [tab, leaving, saveApplied, moveJob, showToast, rollBack],
  );

  const resetSignedOut = useCallback(() => {
    setSavedProfile(null);
    setResume(null);
    setFinished(null);
    setSettling(false);
    setReviewing(false);
    setDraftState(blankDraft);
    setSavedDraft(blankDraft);
    stopScoring();
  }, [stopScoring]);

  // Signed in: loads the profile, or the newest parsed resume to review, and picks up a scoring run already going.
  useEffect(() => {
    if (!authReady) return;
    if (!userId || !token) {
      resetSignedOut();
      setAccountLoaded(true);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const [loadedProfile, latestResume] = await Promise.all([request<SavedProfile>("/profile", { token }), fetchLatestResume(token)]);
        if (cancelled) return;
        setSavedProfile(loadedProfile);
        setResume(latestResume);
        const fromResume = latestResume?.status === "ready" ? latestResume.profile : null;
        if (loadedProfile.profile) {
          const fromProfile = draftFromProfile(loadedProfile.profile);
          setDraftState(fromProfile);
          setSavedDraft(fromProfile);
          setReviewing(false);
          if (loadedProfile.scoring) beginScoring("resume");
        } else if (fromResume) {
          setDraftState(draftFromResume(fromResume));
          setReviewing(true);
        }
      } catch (err) {
        if (!cancelled) showToast(errorMessage(err));
      } finally {
        if (!cancelled) setAccountLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authReady, userId, token, resetSignedOut, beginScoring, showToast]);

  // --- dialogs

  const openDialog = useCallback((next: Dialog) => {
    setDialogClosing(false);
    setDialog((current) => {
      if (!current) dialogOpener.current = document.activeElement;
      return next;
    });
  }, []);

  const closeDialog = useCallback(async (after?: () => void) => {
    uploadRun.current++;
    if (!prefersReducedMotion()) {
      setDialogClosing(true);
      await wait(180);
    }
    setDialog(null);
    setDialogClosing(false);
    if (after) {
      after();
      return;
    }
    pendingWork.current = null;
    (dialogOpener.current as HTMLElement | null)?.focus?.({ preventScroll: true });
  }, []);

  // --- resume upload

  const startUpload = useCallback(
    async (file: File, accessToken: string) => {
      const run = ++uploadRun.current;
      openDialog({ kind: "parsing", file: file.name, step: 0 });
      const ticker = setInterval(
        () => setDialog((d) => (d?.kind === "parsing" && d.step < PARSING_STEPS.length - 1 ? { ...d, step: d.step + 1 } : d)),
        prefersReducedMotion() ? 150 : 650,
      );
      try {
        const form = new FormData();
        form.append("file", file);
        await request("/resume", { method: "POST", body: form, token: accessToken });
        let status: ResumeStatus | null = null;
        for (let poll = 0; poll < 120; poll++) {
          await wait(1500);
          if (run !== uploadRun.current) return;
          status = await fetchLatestResume(accessToken);
          if (status && status.status !== "parsing") break;
        }
        if (run !== uploadRun.current) return;
        if (!status || status.status === "parsing")
          throw new Error("Reading your resume is taking longer than it should. Please try again.");
        if (status.status === "failed" || !status.profile) {
          void closeDialog(() => showToast("We couldn’t read that resume. Try another file."));
          return;
        }
        const parsed = status.profile;
        void closeDialog(() =>
          go("profile", () => {
            setResume(status);
            setDraftState(draftFromResume(parsed));
            setReviewing(true);
          }),
        );
      } catch (err) {
        if (run === uploadRun.current) void closeDialog(() => showToast(errorMessage(err)));
      } finally {
        clearInterval(ticker);
      }
    },
    [openDialog, closeDialog, showToast, go],
  );

  const onFile = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file || dialog?.kind === "parsing") return;
      const problem = !/\.(pdf|doc|docx)$/i.test(file.name)
        ? "That file isn’t a PDF or Word document."
        : file.size > 10 * 1024 * 1024
          ? "That file is over 10 MB. Try a smaller PDF."
          : null;
      if (problem) {
        showToast(problem);
        return;
      }
      if (!session) {
        pendingWork.current = { kind: "file", file };
        openDialog(signInStart);
        return;
      }
      void startUpload(file, session.access_token);
    },
    [dialog?.kind, session, showToast, openDialog, startUpload],
  );

  // --- confirming and saving the profile

  // Saving shows its result at once: Jobs opens on Yours with the run, which follows the stream once the save is in. If
  // the save fails, everything goes back as it was and the profile page returns with the draft to save again.
  const submitProfile = useCallback(
    async (kind: "create" | "confirm" | "save", accessToken: string | null = token, toSave: Draft = draft) => {
      if (toSave.roles.length === 0) {
        const problem = "Add at least one role first";
        if (kind === "create") {
          setFormError(problem);
          document.getElementById("b-role")?.focus();
        } else showToast(problem);
        return;
      }
      if (!accessToken) {
        pendingWork.current = { kind: "basics" };
        openDialog(signInStart);
        return;
      }
      const body = profileFromDraft(toSave);
      const confirmed = draftFromProfile(body);
      const run = ++profileSaves.current;
      const saving = request("/profile/confirm", { method: "POST", token: accessToken, ...jsonBody(body) });
      // Inside the page swap, so the bar the save was made from is still in the old page's picture.
      go("jobs", () => {
        setSavedProfile((s) => ({ profile: body, matches: s?.matches ?? 0, scoring: true }));
        setSavedDraft(confirmed);
        setDraftState(confirmed);
        setReviewing(false);
        setClickedWhileScoring(new Set());
        setFinished(null);
        shownCards.clear();
        beginScoring(kind === "save" ? "resume" : "fresh", saving);
        setTab("yours");
        setQueryText("");
        setSearchWords("");
      });
      try {
        await saving;
        // A changed profile: every list loads again from nothing.
        if (kind === "save" && run === profileSaves.current) {
          loadRuns.current = {};
          setLists({});
        }
      } catch (err) {
        if (run !== profileSaves.current) return; // a newer save is on its way
        stopScoring();
        setSavedProfile(savedProfile);
        setSavedDraft(savedDraft);
        setReviewing(reviewing);
        // The draft it sent, to save again, unless it has been edited since the save set it to confirmed: those edits stay.
        setDraftState((shown) => (draftChanged(shown, confirmed) ? shown : toSave));
        go("profile");
        showToast(errorMessage(err));
      }
    },
    [token, draft, savedProfile, savedDraft, reviewing, openDialog, go, beginScoring, stopScoring, showToast],
  );

  // --- signing in with Google or Microsoft, then carrying on with what the visitor was doing

  // Signing in in another tab reaches this tab as a session change.
  useEffect(() => {
    if (!session || dialog?.kind !== "signin" || dialog.busy) return;
    forgetSignInReturn();
    const work = pendingWork.current;
    pendingWork.current = null;
    if (work?.kind === "file") {
      void startUpload(work.file, session.access_token);
      return;
    }
    void closeDialog(() => {
      if (work?.kind === "basics") {
        void submitProfile("create", session.access_token);
        return;
      }
      go("jobs");
      showToast(`Signed in as ${session.user.email}.`);
    });
    // It reads the pending work at the moment the session arrives.
  }, [session, dialog]);

  const updateSignIn = useCallback((patch: Partial<SignInState>) => setDialog((d) => (d?.kind === "signin" ? { ...d, ...patch } : d)), []);

  // Back from Google or Microsoft, or from their page with the browser's Back button: the visitor is put back where
  // they were, with their draft. Signed in, the upload or the profile they were saving carries on; if not, sign-in
  // opens again, saying what went wrong, to try again.
  const returnChecked = useRef(false);
  useEffect(() => {
    if (!accountLoaded || returnChecked.current) return;
    returnChecked.current = true;
    const problem = callbackProblem(signInCallback, !!session);
    // Takes the code or error off the address, so a reload or a shared link doesn't repeat it.
    const address = new URL(window.location.href);
    const searchBefore = address.search;
    for (const key of ["code", "error", "error_code", "error_description", "error_uri", "sb"]) address.searchParams.delete(key);
    if (address.search !== searchBefore)
      window.history.replaceState(window.history.state, "", `${address.pathname}${address.search}${address.hash}`);
    const signInReturn = takeSignInReturn();
    if (!signInReturn) {
      if (problem) showToast(problem);
      return;
    }
    void (async () => {
      const file = signInReturn.pending === "file" ? await takeStashedResume() : null;
      const work: PendingWork = file ? { kind: "file", file } : signInReturn.pending === "basics" ? { kind: "basics" } : null;
      const settled = !!session && !work;
      if (settled) {
        if (signInReturn.pending === "file") showToast("Signed in. Choose your resume again to upload it.");
        else showToast(`Signed in as ${session.user.email}.`);
      }
      go(
        settled && !savedProfile?.profile ? "profile" : signInReturn.view,
        settled && savedProfile?.profile
          ? undefined
          : () => {
              setDraftState(signInReturn.draft);
              setRestores((n) => n + 1);
            },
      );
      if (!session) {
        pendingWork.current = work;
        openDialog({ ...signInStart, error: problem ?? "", returning: signInReturn.returning });
        return;
      }
      if (work?.kind === "file") void startUpload(work.file, session.access_token);
      else if (work?.kind === "basics") void submitProfile("create", session.access_token, signInReturn.draft);
    })();
    // Runs once, when the first load is done; it reads the page's state at that moment.
  }, [accountLoaded]);

  // Back from the provider's page out of the browser's page cache: the buttons work again, and nothing waits for a return.
  useEffect(() => {
    const listening = new AbortController();
    window.addEventListener(
      "pageshow",
      (event) => {
        if (!event.persisted) return;
        forgetSignInReturn();
        updateSignIn({ busy: null });
      },
      { signal: listening.signal },
    );
    return () => listening.abort();
  }, [updateSignIn]);

  // --- the list shown

  // Scored jobs arrive in Yours; More roles lists the jobs not scored, so it's reloaded once scoring's done. When a run
  // ends, its rows stay as they are until Yours has loaded again, so the list never blinks back to the skeleton.
  const scoringHere = (scoringRunning || settling) && tab === "yours";
  const canLoadMore = !!shownList.nextCursor && !shownList.loading && !shownList.error && !scoringHere;
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !canLoadMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadList(tab, showingTabRows ? "" : searchWords, shownList.nextCursor);
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [canLoadMore, view, tab, showingTabRows, searchWords, shownList.nextCursor, loadList]);

  const arrived = released.filter((m) => !clickedWhileScoring.has(m.jobId) && matchesSearch(m, searchWords) && passesFilters(m, filters));
  let items: (Job | Match)[] = shownList.items;
  if (scoringHere && scoringMode === "fresh") items = arrived;
  else if (scoringHere) {
    const known = new Set(shownList.items.map((item) => item.jobId));
    items = [...shownList.items, ...arrived.filter((m) => !known.has(m.jobId))].sort(
      (a, b) => (isMatch(b) ? b.matchScore : 0) - (isMatch(a) ? a.matchScore : 0),
    );
  }

  // --- which of the top jobs in Yours the user looks at, for retraining the match model (no change on screen)

  // A card at least half on screen for 800ms counts as seen, once a session. Nothing here touches the cards or waits on
  // the network, so the list never notices; a batch that fails to send is dropped.
  const watchingSeen = view === "jobs" && tab === "yours";
  const seenToken = useRef(readyToken);
  seenToken.current = readyToken;
  const seenBuffer = useRef<string[]>([]);
  // The jobs seen this session (this tab, until it closes), so each one is sent once.
  const [seenJobIds] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(readStored("session", SEEN_KEY) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });

  const flushSeen = useRef(() => {
    const ids = seenBuffer.current.splice(0);
    const current = seenToken.current;
    if (ids.length === 0 || !current) return;
    // keepalive lets it finish as the page goes away.
    void request("/jobs/seen", { method: "POST", token: current, keepalive: true, ...jsonBody({ jobIds: ids }) }).catch(() => undefined);
  });

  // Sends what's waiting every 15 seconds, and when the page is hidden or closed.
  useEffect(() => {
    if (!readyToken) return;
    const send = flushSeen.current;
    const timer = setInterval(send, 15_000);
    const listening = new AbortController();
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "hidden") send();
      },
      { signal: listening.signal },
    );
    window.addEventListener("pagehide", send, { signal: listening.signal });
    return () => {
      clearInterval(timer);
      listening.abort();
      send();
    };
  }, [readyToken]);

  // Leaving Yours sends what's waiting.
  useEffect(() => {
    if (!watchingSeen) flushSeen.current();
  }, [watchingSeen]);

  // Watches the top cards while Yours is showing, again as they change (live scoring fills the list as it goes).
  const topIds = items
    .slice(0, 20) // only the top of Yours counts
    .map((item) => item.jobId)
    .join(",");
  useEffect(() => {
    if (!readyToken || !watchingSeen || !topIds) return;
    const timers = new Map<Element, ReturnType<typeof setTimeout>>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.id!;
          clearTimeout(timers.get(entry.target));
          timers.delete(entry.target);
          if (!entry.isIntersecting || entry.intersectionRatio < 0.5 || seenJobIds.has(id)) continue;
          timers.set(
            entry.target,
            setTimeout(() => {
              timers.delete(entry.target);
              if (seenJobIds.has(id)) return;
              seenJobIds.add(id);
              writeStored("session", SEEN_KEY, JSON.stringify([...seenJobIds])); // storage full or blocked: the count is only a little off
              seenBuffer.current.push(id);
              observer.unobserve(entry.target);
            }, 800),
          );
        }
      },
      { threshold: [0, 0.5] },
    );
    for (const id of topIds.split(",")) {
      const card = seenJobIds.has(id) ? null : cardOf(id);
      if (card) observer.observe(card);
    }
    return () => {
      observer.disconnect();
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, [readyToken, watchingSeen, topIds, seenJobIds]);

  // Cards that came from the stream flash as they arrive; one the list already showed (a run picked up again) doesn't.
  const arriving = useMemo(() => {
    const listed = new Set(shownList.items.map((item) => item.jobId));
    return new Set(released.filter((m) => !listed.has(m.jobId)).map((m) => m.jobId));
  }, [released, shownList.items]);

  // --- the profile bars

  const setDraft = useCallback((patch: Partial<Draft>) => {
    setDraftState((d) => ({ ...d, ...patch }));
    setFormError("");
  }, []);
  const reviewBar = view === "profile" && reviewing && !!session && !dialog;
  const saveBar = view === "profile" && ready && draftChanged(draft, savedDraft) && !dialog;

  const menuItems = signedIn
    ? [
        { label: "Your profile", icon: ProfileIcon, run: () => go("profile") },
        {
          label: "Sign out",
          icon: SignOutIcon,
          run: async () => {
            await (await loadSupabase()).auth.signOut();
            resetSignedOut();
            setSession(null);
            go("jobs");
            showToast("Signed out.");
          },
        },
      ]
    : [
        {
          label: "Log in",
          icon: LogInIcon,
          run: () => {
            pendingWork.current = null;
            openDialog({ ...signInStart, returning: true });
          },
        },
        { label: "Create profile", icon: CreateProfileIcon, run: () => go("profile") },
      ];
  const menuButton = {
    ref: menuTrigger,
    type: "button" as const,
    "aria-haspopup": "menu" as const,
    "aria-expanded": menuOpen,
    "aria-controls": menuOpen ? "pmenu" : undefined,
    onClick: () => setMenuOpen((was) => !was),
  };

  return (
    <>
      <header className="hdr">
        <div className="top">
          <a
            href="#jobs"
            className="brand"
            id="home"
            aria-label="ApplyAhead, go to Jobs"
            onClick={(e) => {
              e.preventDefault();
              go("jobs");
            }}
          >
            <LogoIcon />
            <span className="brand-name">ApplyAhead</span>
          </a>
          <div className="navr">
            <nav className="links" aria-label="Main">
              <button
                type="button"
                className="link"
                id="nav-jobs"
                aria-current={view === "jobs" ? "page" : "false"}
                onClick={() => go("jobs")}
              >
                Jobs
              </button>
              <button
                type="button"
                className="link"
                id="nav-how"
                aria-current={view === "how" ? "page" : "false"}
                aria-label="Why you’re ahead"
                onClick={() => go("how")}
              >
                <StarIcon />
                <span>Why you’re ahead</span>
              </button>
            </nav>
            <div className="pmenu-wrap">
              {signedIn ? (
                <button {...menuButton} className="avatar" id="avatar" aria-current={view === "profile" ? "page" : "false"}>
                  <span>{initialsOf(name, "Y")}</span>
                  <b className="sr"> Account menu</b>
                </button>
              ) : (
                <button {...menuButton} className="cta pbtn" id="cta">
                  Profile
                  <ChevronIcon />
                </button>
              )}
              {menuOpen && (
                <div className="pmenu" id="pmenu" role="menu" aria-label="Account" ref={menu}>
                  {menuItems.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        menuTrigger.current?.focus({ preventScroll: true });
                        item.run();
                      }}
                    >
                      <item.icon />
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </header>
      <main>
        <section
          ref={hero}
          id="hero"
          className="hero"
          data-view={view === "privacy" ? "doc" : view === "how" ? "how" : view === "profile" ? "profile" : "main"}
          dangerouslySetInnerHTML={{ __html: HERO_ART }}
        />
        <div id="view">
          <Suspense fallback={null}>
            {view === "jobs" && (
              <JobsPage
                ready={ready}
                name={name}
                search={search}
                filters={filters}
                onFilters={setFilters}
                kinds={stats}
                tab={tab}
                onTab={setTab}
                counts={tabCounts}
                items={items}
                clickedAt={shownList.clickedAt}
                scoring={scoringHere}
                run={{ running: scoringRunning, ...progress, finished }}
                arriving={arriving}
                leaving={leaving}
                loading={!scoringHere && shownList.loading}
                error={(!scoringHere && shownList.error) || null}
                retry={retry}
                sentinel={sentinel}
                onApply={applyToJob}
                onMoveBack={(job) => void moveBack(job, shownList.clickedAt[job.jobId] ?? null)}
                goProfile={() => go("profile")}
                seeScore={() => {
                  go("profile");
                  // Once Add your profile has arrived, brings "Choose your resume" into view and sets it pulsing three
                  // times (app.css), so the next step is obvious. It takes focus too, so Enter opens the file chooser.
                  // Choosing a file stops it.
                  setTimeout(() => {
                    const button = document.querySelector<HTMLElement>(".welcome .upl");
                    if (!button) return;
                    const box = button.getBoundingClientRect();
                    if (box.top < 80 || box.bottom > window.innerHeight - 24)
                      button.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
                    button.querySelector("input")?.focus({ preventScroll: true });
                    document.documentElement.classList.add("nudge-upload");
                    const listening = new AbortController();
                    document.addEventListener(
                      "change",
                      (event) => {
                        if (!(event.target as Element).closest?.(".upl")) return;
                        document.documentElement.classList.remove("nudge-upload");
                        listening.abort();
                      },
                      { capture: true, signal: listening.signal },
                    );
                  }, 700);
                }}
                goHow={() => go("how")}
              />
            )}
            {view === "how" && <HowPage stats={stats} scored={ready ? (savedProfile?.matches ?? 0) : null} />}
            {view === "profile" && !hasProfile && (
              <AddProfilePage
                key={restores}
                draft={draft}
                setDraft={setDraft}
                error={formError}
                onFile={onFile}
                onCreate={() => void submitProfile("create")}
              />
            )}
            {view === "profile" && hasProfile && (
              <ProfilePage
                draft={draft}
                setDraft={setDraft}
                name={name}
                initials={initialsOf(name, "You")}
                resume={resume}
                barShown={reviewBar || saveBar}
                onFile={onFile}
              />
            )}
            {view === "privacy" && <PrivacyPage go={go} />}
          </Suspense>
        </div>
      </main>
      <footer className="footer">
        <nav aria-label="Legal">
          <a
            className="flink"
            href="#privacy"
            onClick={(e) => {
              e.preventDefault();
              go("privacy");
            }}
          >
            Privacy Policy
          </a>
        </nav>
        <p>© 2026 ApplyAhead</p>
      </footer>
      {(reviewBar || saveBar) && (
        <div className="fbar-wrap" key={reviewBar ? "review" : "save"}>
          <div className="fbar" role="region" aria-label="Actions">
            {reviewBar ? (
              <>
                <span>Looks right?</span>
                <button type="button" className="choose" onClick={() => void submitProfile("confirm")}>
                  Find my matches
                </button>
              </>
            ) : (
              <>
                <span>You have unsaved changes</span>
                <button
                  type="button"
                  className="ghost dark"
                  onClick={() => {
                    setDraftState(savedDraft);
                    setFormError("");
                  }}
                >
                  Discard
                </button>
                <button type="button" className="choose" onClick={() => void submitProfile("save")}>
                  Save and rescore
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {toast && (
        <div className={`toast${toast.leaving ? " out" : ""}`} role="status" aria-live="polite">
          <span>{toast.text}</span>
          {toast.action && (
            <button
              type="button"
              className="toast-btn"
              onClick={() => {
                toast.action?.run();
                hideToast();
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
      {/* The scrim fades and the panel scales in from .96; it closes faster than it opens. Tab stays inside it. Esc and the
          scrim close it (a dialog draws its own close button); the parsing dialog can't be closed. */}
      {dialog && (
        <div
          className={`modal${dialogClosing ? " closing" : ""}`}
          onClick={(e) => {
            if (e.target === e.currentTarget && dialog.kind !== "parsing") void closeDialog();
          }}
        >
          <div
            ref={dialogBox}
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="m-h"
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key === "Escape" && dialog.kind !== "parsing") {
                event.stopPropagation();
                void closeDialog();
                return;
              }
              if (event.key !== "Tab") return;
              const focusable = [
                ...event.currentTarget.querySelectorAll<HTMLElement>(
                  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), [tabindex]:not([tabindex="-1"])',
                ),
              ];
              if (focusable.length === 0) return;
              const first = focusable[0]!;
              const last = focusable[focusable.length - 1]!;
              if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) {
                event.preventDefault();
                last.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
              }
            }}
          >
            <div id="modal-body">
              {dialog.kind === "parsing" && <ParsingDialog state={dialog} employers={stats?.employers ?? null} />}
              {dialog.kind === "signin" && (
                <SignInDialog
                  state={dialog}
                  onProvider={async (provider) => {
                    // The browser leaves for the provider. What the visitor was doing is saved first, so it can carry on when
                    // they're back.
                    updateSignIn({ busy: provider, error: "" });
                    const work = pendingWork.current;
                    await saveSignInReturn(
                      { view, draft, pending: work?.kind ?? null, returning: !!dialog.returning },
                      work?.kind === "file" ? work.file : null,
                    );
                    // Leaves for Google or Microsoft, which send the browser back to this page.
                    const { origin, pathname, hash } = window.location;
                    const supabase = await loadSupabase();
                    const { error } = await supabase.auth.signInWithOAuth({
                      provider,
                      options: {
                        redirectTo: `${origin}${pathname}${hash}`,
                        // Microsoft leaves the email address and name out of its token unless asked; every account needs an email address.
                        ...(provider === "azure" ? { scopes: "email profile" } : {}),
                      },
                    });
                    if (!error) return;
                    forgetSignInReturn();
                    updateSignIn({ busy: null, error: SIGN_IN_FAILED });
                  }}
                  onClose={() => void closeDialog()}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
