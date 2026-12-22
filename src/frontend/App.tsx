import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import type { Session } from "@supabase/supabase-js";
import { errorMessage, request } from "./api/client";
import type { Job, Stats } from "./api/jobs";
import { isMatch, type Match, type MatchCounts } from "./api/matches";
import type { SavedProfile } from "./api/profile";
import { fetchLatestResume, type ResumeStatus } from "./api/resume";
import { HERO_ART } from "./pages/jobs/components/heroArt";
import { ChevronIcon, CreateProfileIcon, LogInIcon, LogoIcon, ProfileIcon, SignOutIcon, StarIcon } from "./pages/jobs/components/Icons";
import { callbackProblem } from "./pages/auth/helpers/signIn";
import { SignInDialog } from "./pages/auth/components/SignInDialog";
import { type PendingWork, saveSignInReturn, takeSignInReturn } from "./pages/auth/helpers/signInReturn";
import { passesFilters, type Filters } from "./pages/jobs/helpers/filters";
import { canAnimate, cardOf, closeUp, flyFromTab, flyToTab } from "./pages/jobs/helpers/flyToTab";
import { tailoredJobs } from "./pages/jobs/components/TailorDialog";
import {
  draftChanged,
  draftFromProfile,
  draftFromResume,
  draftProblem,
  profileFromDraft,
  RESUME_ACCEPT,
  type Draft,
} from "./pages/auth/helpers/draft";
import { ParsingDialog, PARSING_STEPS, type ParsingState } from "./pages/auth/components/ParsingDialog";
import {
  currentSession,
  freshToken,
  hasStoredSession,
  loadSupabase,
  mayBeSignedIn,
  SESSION_KEY_PATTERN,
  signInCallback,
} from "./pages/auth/helpers/auth";
import { watchAway } from "./pages/jobs/helpers/away";
import { introState, endIntro, startIntro } from "./pages/info/helpers/cinematicIntro";
import { initialsOf } from "./pages/jobs/helpers/format";
import { prefersReducedMotion, wait } from "./pages/jobs/helpers/reducedMotion";
import { viewFromHash, type View } from "./pages/jobs/helpers/router";
import { readStored, writeStored } from "./pages/auth/helpers/storage";
import { trapTab } from "./pages/jobs/helpers/trapTab";
import { readClicks, saveClicks } from "./pages/jobs/helpers/visitorClicks";
import { JobsPage, type Tab } from "./pages/jobs/view/JobsPage";
import { SkeletonRows } from "./pages/jobs/components/SkeletonRows";

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// App.tsx
//
//   lazy pages, types
//   App
//      1 · routing
//      2 · state
//      3 · header menu
//      4 · hero art
//      5 · modal focus
//      6 · session
//      7 · toasts
//      8 · stats, preload, page title
//      9 · jobs tab, search, filters
//     10 · job lists
//     11 · matches loading
//     12 · tab counts, moving jobs
//     13 · apply, move back
//     14 · account: load, sign out, refresh
//     15 · modal open, close
//     16 · resume upload
//     17 · save profile
//     18 · sign in with Google
//     19 · infinite scroll
//     20 · seen jobs tracking
//     21 · profile save bar
//     22 · menu items
//     23 · render
//   helpers: page switching, hero art, header menu, session, job lists, profile, tab visibility
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// lazy pages
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

// Jobs comes with the page; the others load when first opened, or once the page has settled, so they're there in time.
const pageLoaders = {
  how: () => import("./pages/info/view/HowPage"),
  privacy: () => import("./pages/info/view/PrivacyPage"),
  add: () => import("./pages/auth/view/AddProfilePage"),
  profile: () => import("./pages/auth/view/ProfilePage"),
};
const unloaded = () => ({ default: PageNotLoaded });
const HowPage = lazy(() => pageLoaders.how().then((m) => ({ default: m.HowPage }), unloaded));
const PrivacyPage = lazy(() => pageLoaders.privacy().then((m) => ({ default: m.PrivacyPage }), unloaded));
const AddProfilePage = lazy(() => pageLoaders.add().then((m) => ({ default: m.AddProfilePage }), unloaded));
const ProfilePage = lazy(() => pageLoaders.profile().then((m) => ({ default: m.ProfilePage }), unloaded));

function PageNotLoaded() {
  return (
    <section className="profile">
      <div className="card">
        <div className="notice">
          <h1 className="title title-sm">We couldn’t load this page</h1>
          <p role="alert">Check your connection and try again.</p>
          <button type="button" className="ghost" onClick={() => window.location.reload()}>
            Try again
          </button>
        </div>
      </div>
    </section>
  );
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// types, storage keys
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

type SignInState = { kind: "signin"; busy: boolean; error: string; fromLogin?: boolean };
type Dialog = ParsingState | SignInState;

const signInStart = { kind: "signin" as const, busy: false, error: "" };

interface JobList {
  items: (Job | Match)[];
  clickedAt: Record<string, string>; // jobId to when it was applied to, on the Applied tab
  nextCursor: string | null;
  loading: boolean;
  error: string;
  loaded: boolean; // a page has arrived
}

const unloadedList: JobList = { items: [], clickedAt: {}, nextCursor: null, loading: true, error: "", loaded: false };

type ListPage = Pick<JobList, "items" | "clickedAt" | "nextCursor"> & { counts?: MatchCounts; total?: number };

type SaveResult = { ok: true } | { ok: false; error: string };

type KeptDraft = { userId: string | null; draft: Draft; reviewing: boolean };

type JobsView = { ready: boolean; tab: Tab; words: string; filters: Filters };

const SEEN_KEY = "applyahead.seen";
const NEEDS_PROFILE_KEY = "applyahead:needsProfile";
const JOBS_VIEW_KEY = "applyahead:jobsView";

const DRAFT_KEY = "applyahead:draft";
const UPLOAD_KEY = "applyahead:upload";

export default function App() {
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 1 · routing
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const [view, setView] = useState<View>(() => viewFromHash(window.location.hash));
  // The page being shown or on its way: a page swap renders a moment later (a view transition first captures the old
  // page), and a Back or a link in that moment must compare against where it's going, not where it was.
  const viewTo = useRef(view);
  const viewScroll = useRef<Partial<Record<View, number>>>({});

  useEffect(() => {
    window.history.replaceState({ view: viewTo.current }, "", `#${viewTo.current}`);
    const listening = new AbortController();
    window.addEventListener(
      "popstate",
      () => {
        const next = viewFromHash(window.location.hash);
        if (next === viewTo.current) return;
        viewScroll.current[viewTo.current] = window.scrollY;
        viewTo.current = next;
        swapPage(() => setView(next), viewScroll.current[next]);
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
    viewScroll.current[viewTo.current] = window.scrollY;
    viewTo.current = next;
    swapPage(() => {
      before?.();
      setView(next);
    });
  }, []);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 2 · state
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(() => !mayBeSignedIn());
  const [toast, setToast] = useState<{ text: string; leaving: boolean } | null>(null);
  const [accountLoaded, setAccountLoaded] = useState(() => !mayBeSignedIn());
  const [accountError, setAccountError] = useState("");
  const [accountAsk, setAccountAsk] = useState(0);
  const [savedProfile, setSavedProfile] = useState<SavedProfile | null>(null);
  const [resume, setResume] = useState<ResumeStatus | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [draft, setDraftState] = useState<Draft>(() => keptDraft(null)?.draft ?? {});
  const [savedDraft, setSavedDraft] = useState<Draft>({}); // the saved profile, to tell what's changed
  const [formError, setFormError] = useState("");
  const [needsProfile, setNeedsProfile] = useState(() => readStored("session", NEEDS_PROFILE_KEY) !== null); // they tried to log in with no profile: Create profile says to make one
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dialogClosing, setDialogClosing] = useState(false);
  const [keptView] = useState(() => JSON.parse(readStored("session", JOBS_VIEW_KEY) ?? "null") as JobsView | null);
  const [tab, setTab] = useState<Tab>(keptView?.tab ?? (accountLoaded ? "more" : "yours"));
  const [firstTab] = useState(tab);
  const [tabFor, setTabFor] = useState<boolean | null>(null);
  const [query, setQueryText] = useState(keptView?.words ?? "");
  const [searchWords, setSearchWords] = useState(keptView?.words ?? ""); // the keywords the lists are filtered by: the box's, once Enter is pressed
  const [filters, setFilters] = useState<Filters>(keptView?.filters ?? {});
  const [stats, setStats] = useState<Stats | null>(null);
  const [restores, setRestores] = useState(0); // drafts put back after signing in: the profile page starts afresh with each

  const dialogOpener = useRef<Element | null>(null);
  const pendingWork = useRef<PendingWork>(null);
  const uploadRun = useRef(0);
  const profileSaves = useRef(0); // each save of the profile, so only the latest one's failure rolls it back
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const token = session?.access_token ?? null;
  const userId = session?.user.id ?? null;
  const signedIn = !!session;
  const ready = !!session && !!savedProfile?.profile;
  const readyToken = ready ? token : null; // signed in with a confirmed profile: the tabs list the user's matches
  const hasProfile = !!session && (!!savedProfile?.profile || reviewing);
  const userMetadata = session?.user.user_metadata;
  const name = (userMetadata?.full_name as string | undefined) ?? (userMetadata?.name as string | undefined) ?? "";

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 3 · header menu
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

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

  // The banner they were sent to Create profile with stays until they confirm a profile or sign out.
  const keepNeedsProfile = useCallback((needs: boolean) => {
    writeStored("session", NEEDS_PROFILE_KEY, needs ? "1" : null);
    setNeedsProfile(needs);
  }, []);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 4 · hero art
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Each page's art plays its intro on every visit, once the tab is visible; the first visit in a session also gets the
  // cinematic intro (info/helpers/cinematicIntro). Why you’re ahead ends its intro itself, once its pipeline's last badge pops.
  const climb = ready || !accountLoaded ? 0.78 : hasProfile ? 0.6 : 0.42; // where the climber walks to on the profile pages
  const hero = useRef<HTMLElement>(null);
  const climbFrame = useRef(0);
  const climbNow = useRef(climb);
  climbNow.current = climb;
  const viewNow = useRef(view);
  viewNow.current = view;

  // A press on a main button sends a soft ripple out from where it was touched; with a fine pointer, the artwork drifts a
  // few pixels towards it.
  useEffect(() => {
    const art = hero.current;
    document.addEventListener("pointerdown", rippleOnPress, { passive: true });
    const drifts = !!art && !!window.matchMedia?.("(hover:hover) and (pointer:fine)").matches;
    if (drifts) {
      art.addEventListener("pointermove", driftArt, { passive: true });
      art.addEventListener("pointerleave", settleArt);
    }
    return () => {
      document.removeEventListener("pointerdown", rippleOnPress);
      art?.removeEventListener("pointermove", driftArt);
      art?.removeEventListener("pointerleave", settleArt);
    };
  }, []);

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

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 5 · modal focus
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Focus moves into it as it opens, and again when it changes to another dialog.
  const dialogBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = dialogBox.current;
    if (root) (root.querySelector<HTMLElement>("[data-autofocus]") ?? root).focus({ preventScroll: true });
  }, [dialog?.kind]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 6 · session
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // The signed-in session, if any. A visitor with nothing stored is known to be signed out at once, without loading the
  // Supabase client; it loads when a session may exist, or when one appears from signing in on another tab.
  useEffect(() => {
    const sessionWatch = { started: false, stopped: false, subscription: null as { unsubscribe: () => void } | null };
    if (mayBeSignedIn()) void followSession(sessionWatch, setSession, setAuthReady, setAccountError);
    const listening = new AbortController();
    window.addEventListener(
      "storage",
      (event) => {
        if (event.key && SESSION_KEY_PATTERN.test(event.key) && event.newValue)
          void followSession(sessionWatch, setSession, setAuthReady, setAccountError);
      },
      { signal: listening.signal },
    );
    return () => {
      sessionWatch.stopped = true;
      sessionWatch.subscription?.unsubscribe();
      listening.abort();
    };
  }, []);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 7 · toasts
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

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
  const showToast = useCallback(
    (text: string) => {
      clearTimeout(toastTimer.current);
      setToast({ text, leaving: false });
      toastTimer.current = setTimeout(hideToast, 4200);
    },
    [hideToast],
  );
  // Signed in with a confirmed profile: the cards offer Tailor.
  const tailor = useMemo(() => (readyToken ? { token: readyToken, toast: showToast } : null), [readyToken, showToast]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 8 · stats, preload, page title
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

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
      profile: hasProfile || !accountLoaded ? "Your profile" : "Add your profile",
      privacy: "Privacy Policy",
    }[view];
    document.title = `${page} · ApplyAhead`;
  }, [view, hasProfile, accountLoaded]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 9 · jobs tab, search, filters
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  if (accountLoaded && tabFor !== ready) {
    setTabFor(ready);
    if (tabFor !== null || (tab === firstTab && keptView?.ready !== ready)) setTab(ready ? "yours" : "more");
  }
  useEffect(() => {
    const kept: JobsView = { ready: accountLoaded ? ready : (keptView?.ready ?? true), tab, words: searchWords, filters };
    writeStored("session", JOBS_VIEW_KEY, JSON.stringify(kept));
  }, [accountLoaded, ready, tab, searchWords, filters, keptView]);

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

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 10 · job lists
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Each tab's list is held. A new tab, filter or search, or coming back to Jobs, reads it from the server again.
  const listOwner = ready && token ? `u:${userId ?? ""}` : "v";
  const listsKey = `${listOwner}|${JSON.stringify(filters)}|${searchWords}`;
  const listKey = `${listsKey}|${tab}`;
  const [lists, setLists] = useState<Partial<Record<Tab, JobList>>>({});
  const list = lists[tab] ?? unloadedList;
  const setList = useCallback(
    (t: Tab, change: (was: JobList) => JobList) => setLists((all) => ({ ...all, [t]: change(all[t] ?? unloadedList) })),
    [],
  );
  const [matchCounts, setMatchCounts] = useState<MatchCounts | null>(null);
  const [feedTotal, setFeedTotal] = useState<number | null>(null);
  const [visitorApplied, setVisitorApplied] = useState(() => readClicks().length);
  const loadRun = useRef(0); // only the latest load is shown
  const listNow = { key: listKey, who: listOwner, token: readyToken, tab, filters, words: searchWords, list };
  const listContext = useRef(listNow);
  listContext.current = listNow;
  const saveQueues = useRef(new Map<string, Promise<SaveResult>>()); // each job's Apply and Move back requests, in order

  const flyingJobs = useRef(new Set<string>()); // flying, or waiting for the user to come back before it flies
  const movesMade = useRef(0);

  const [heldKey, setHeldKey] = useState(listsKey);
  if (heldKey !== listsKey) {
    setHeldKey(listsKey);
    setLists({});
    setMatchCounts(null);
    setFeedTotal(null);
  }

  // Loads the list on screen: its first page, or the one after the cursor. The rows already shown stay up meanwhile.
  const loadList = useCallback(
    async (cursor: string | null): Promise<boolean> => {
      const { key, token: auth, tab: t, filters: listFilters, words, list: shown } = listContext.current;
      const refresh = !cursor && shown.loaded;
      const run = ++loadRun.current;
      const replaced = () => loadRun.current !== run || listContext.current.key !== key;
      if (!refresh) setList(t, (was) => ({ ...was, loading: true, error: "" }));
      try {
        let page = null as ListPage | null;
        let moves = 0;
        while (!page || (refresh && page.nextCursor && page.items.length < shown.items.length)) {
          await Promise.all(saveQueues.current.values()); // so the list read has the jobs just applied to or moved back
          while (flyingJobs.current.size) await wait(100);
          if (replaced()) return true;
          if (moves !== movesMade.current) page = null;
          moves = movesMade.current;
          const next: ListPage = await readPage(t, auth, words, listFilters, page ? page.nextCursor : cursor);
          if (replaced()) return true;
          if (moves !== movesMade.current || flyingJobs.current.size) page = null;
          else page = page ? { ...next, items: [...page.items, ...next.items], clickedAt: { ...page.clickedAt, ...next.clickedAt } } : next;
        }
        const read = page;
        setList(t, (was) => {
          const earlier = cursor ? was.items : [];
          const known = new Set(earlier.map((item) => item.jobId));
          return {
            items: [...earlier, ...read.items.filter((item) => !known.has(item.jobId))],
            clickedAt: { ...(cursor ? was.clickedAt : {}), ...read.clickedAt },
            nextCursor: read.nextCursor,
            loading: false,
            error: "",
            loaded: true,
          };
        });
        if (!auth) setVisitorApplied(readClicks().length);
        if (page.counts) setMatchCounts(page.counts);
        if (page.total !== undefined) setFeedTotal(page.total);
        return true;
      } catch (err) {
        if (!replaced()) setList(t, (was) => ({ ...was, loading: false, error: refresh ? was.error : errorMessage(err) }));
        return false;
      }
    },
    [setList],
  );

  const onJobs = view === "jobs";
  const countShown = onJobs || view === "how";
  useEffect(() => {
    if (!accountLoaded || !onJobs) return;
    if (!listContext.current.list.loaded) {
      void loadList(null);
      return;
    }
    const timer = setTimeout(() => void loadList(null), 300);
    return () => clearTimeout(timer);
  }, [accountLoaded, onJobs, listKey, loadList]);

  const tabScroll = useRef<Partial<Record<Tab, number>>>({});
  useEffect(() => {
    tabScroll.current = {};
  }, [listsKey]);
  const changeTab = useCallback((next: Tab) => {
    const tabsTop = window.scrollY + (document.querySelector(".tabs")?.getBoundingClientRect().top ?? 0);
    const from = window.scrollY;
    tabScroll.current[listContext.current.tab] = from;
    flushSync(() => setTab(next));
    const to = tabScroll.current[next];
    if (to !== undefined && Math.max(from, to) > tabsTop) window.scrollTo(0, to);
  }, []);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 11 · matches loading
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Whether the user's matches are being prepared, asked apart from the lists, so a new tab, filter or search doesn't
  // touch it. It's kept as the user they're being prepared for, so another's isn't shown.
  const [matchesLoadingFor, setMatchesLoadingFor] = useState<string | null>(null);
  const [matchesLoadingAsk, setMatchesLoadingAsk] = useState(0); // one more asks again now, and drops the answer on its way
  const matchesLoading = !!readyToken && matchesLoadingFor !== null && matchesLoadingFor === userId;
  const wereMatchesLoading = useRef(matchesLoading);
  wereMatchesLoading.current = matchesLoading;

  // Asked when Jobs opens, then every few seconds until they're ready. Then the list loads again before the banner says
  // so, so its rows and counts are the new ones, and How's count of matches loads too.
  useEffect(() => {
    if (!accountLoaded || !countShown || !readyToken) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const now = await request<{ loading: boolean }>("/jobs/loading", readyToken).catch(() => null);
      if (stopped) return;
      const ended = !!now && !now.loading && wereMatchesLoading.current;
      if (ended) {
        const shown = listContext.current.tab;
        setLists((all) => ({ [shown]: all[shown] }));
        await loadList(null);
      }
      if (stopped) return;
      if (now) setMatchesLoadingFor(now.loading ? userId : null);
      if (ended) {
        request<SavedProfile>("/profile", readyToken).then(
          (saved) => {
            setSavedProfile(saved);
            if (saved.matches > 0) void import("./pages/auth/helpers/celebrate").then((m) => m.celebrate());
          },
          () => undefined,
        );
      }
      // An ask that failed is tried again only while they were being prepared.
      if (now ? now.loading : wereMatchesLoading.current) timer = setTimeout(() => void ask(), 3000);
    };
    void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [accountLoaded, onJobs, countShown, readyToken, userId, matchesLoadingAsk, loadList]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 12 · tab counts, moving jobs
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Until the counts for a new tab, filters or words are in, the tabs keep the last ones.
  const lastCounts = useRef<Record<Tab, number> | null>(null);
  const tabCounts = useMemo<Record<Tab, number> | null>(() => {
    if (listOwner !== "v") {
      return matchCounts ? { yours: matchCounts.yours, more: matchCounts.more, clicked: matchCounts.applied } : lastCounts.current;
    }
    const applied =
      visitorApplied && readClicks().filter(({ job }) => passesFilters(job, filters) && matchesSearch(job, searchWords)).length;
    const rows = lists.more?.loaded && !lists.more.nextCursor ? lists.more.items.length : null;
    return {
      yours: 0,
      more: rows !== null ? rows : feedTotal === null ? (lastCounts.current?.more ?? 0) : Math.max(0, feedTotal - applied),
      clicked: applied,
    };
  }, [listOwner, filters, searchWords, matchCounts, feedTotal, visitorApplied, lists.more]);
  lastCounts.current = tabCounts;

  const retry = useCallback(() => {
    void loadList(list.items.length ? list.nextCursor : null);
    setMatchesLoadingAsk((n) => n + 1);
  }, [list, loadList]);

  // Takes a job out of the tab's list.
  const removeJob = useCallback(
    (t: Tab, jobId: string) => setList(t, (l) => ({ ...l, items: l.items.filter((item) => item.jobId !== jobId) })),
    [setList],
  );

  // Puts a job into the tab's list, if the job passes its words and filters, where it belongs
  // among the rows already there.
  const insertJob = useCallback(
    (t: Tab, job: Job | Match, appliedAt?: string) => {
      const { words, filters: on } = listContext.current;
      if (!matchesSearch(job, words) || !passesFilters(job, on)) return;
      setList(t, (l) => {
        if (!l.loaded) return l;
        const rest = l.items.filter((item) => item.jobId !== job.jobId);
        // Where it goes: Yours by score then job id (as the server orders it), More roles newest first, Applied at the top.
        const after = rest.findIndex((other) =>
          t === "yours" && isMatch(job) && isMatch(other)
            ? other.matchScore < job.matchScore || (other.matchScore === job.matchScore && other.jobId < job.jobId)
            : other.postedAt < job.postedAt,
        );
        const at = t === "clicked" ? 0 : after === -1 ? rest.length : after;
        if (at === rest.length && l.nextCursor) return { ...l, items: rest }; // it belongs on a page not loaded yet
        const clickedAt = appliedAt ? { ...l.clickedAt, [job.jobId]: appliedAt } : l.clickedAt;
        return { ...l, items: [...rest.slice(0, at), job, ...rest.slice(at)], clickedAt };
      });
    },
    [setList],
  );

  // A job moved between tabs: their counts follow.
  const moveCount = useCallback((from: Tab, to: Tab, job: Job | Match) => {
    const { who, words, filters: on } = listContext.current;
    const yours = Number(to === "yours") - Number(from === "yours");
    if (who !== "v" && yours) setSavedProfile((s) => s && { ...s, matches: Math.max(0, s.matches + yours) });
    if (who === "v") {
      if (to === "clicked") setVisitorApplied((n) => n + 1);
      if (from === "clicked") setVisitorApplied((n) => Math.max(0, n - 1));
      return;
    }
    if (!matchesSearch(job, words) || !passesFilters(job, on)) return;
    setMatchCounts((c) => c && { ...c, [countField(from)]: Math.max(0, c[countField(from)] - 1), [countField(to)]: c[countField(to)] + 1 });
  }, []);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 13 · apply, move back
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Every move shows at once; its request runs behind it, one job's requests in order. When one fails and nothing has
  // moved the job since, the job goes back where it was and the toast says why.
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const moveVersions = useRef(new Map<string, number>()); // each job's latest move

  const saveApplied = useCallback(
    (job: Job | Match, applied: boolean): Promise<SaveResult> => {
      movesMade.current++;
      if (!readyToken) {
        const others = readClicks().filter((click) => click.job.jobId !== job.jobId);
        saveClicks(applied ? [{ job, at: isoNow() }, ...others] : others);
        const saved = readClicks().some((click) => click.job.jobId === job.jobId) === applied;
        return Promise.resolve(saved ? { ok: true } : { ok: false, error: "Your browser didn’t let us save this job to Applied." });
      }
      const before = saveQueues.current.get(job.jobId) ?? Promise.resolve<SaveResult>({ ok: true });
      const queued = before
        .then(() => freshToken(userId, readyToken))
        .then((auth) => request(`/jobs/${encodeURIComponent(job.jobId)}/applied`, auth, applied ? "POST" : "DELETE"))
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
    [userId, readyToken],
  );

  const moveJob = useCallback(
    (job: Job | Match, from: Tab, to: Tab, appliedAt?: string) => {
      movesMade.current++;
      removeJob(from, job.jobId);
      insertJob(to, job, appliedAt);
      moveCount(from, to, job);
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
      showToast(`${openedText(job)}. Saved to Applied.`);
      const result = await saving;
      if (!result.ok) await rollBack(job, version, result.error, "clicked", from);
    },
    [saveApplied, moveJob, showToast, rollBack],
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
      // The Tailor dialog's Apply isn't inside the card.
      void moveToApplied(job, event.currentTarget.closest<HTMLElement>("article.job") ?? cardOf(job.jobId));
    },
    [tab, leaving, moveToApplied, showToast],
  );

  // Move back: the card slides out of Applied to Yours when it has a score, or More roles when it doesn't.
  const moveBack = useCallback(
    async (job: Job | Match, appliedAt: string | null) => {
      if (tab !== "clicked" || leaving.has(job.jobId) || flyingJobs.current.has(job.jobId)) return;
      const to: Tab = isMatch(job) ? "yours" : "more";
      const version = nextVersion(moveVersions.current, job.jobId);
      flyingJobs.current.add(job.jobId);
      const saving = saveApplied(job, false);
      setLeaving((s) => new Set(s).add(job.jobId));
      if (!prefersReducedMotion()) await wait(200);
      flyingJobs.current.delete(job.jobId);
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

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 14 · account: load, sign out, refresh
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const resetSignedOut = useCallback(() => {
    uploadRun.current++;
    profileSaves.current++;
    tailoredJobs.clear();
    seenJobIds.clear();
    writeStored("session", SEEN_KEY, null);
    setDialog((current) => (current?.kind === "parsing" ? null : current));
    setSavedProfile(null);
    setResume(null);
    setReviewing(false);
    setDraftState({});
    setSavedDraft({});
    setQueryText("");
    setSearchWords("");
    setFilters({});
    keepNeedsProfile(false);
  }, [keepNeedsProfile]);

  // Signed in: loads the profile, or the newest parsed resume to review.
  const accountLoadedFor = useRef<string | null>(null);
  const wasSignedIn = useRef(hasStoredSession());
  useEffect(() => {
    if (!authReady) return;
    if (!userId || !token) {
      if (accountLoadedFor.current) resetSignedOut();
      else keepNeedsProfile(false);
      accountLoadedFor.current = null;
      setAccountError("");
      setAccountLoaded(true);
      if (wasSignedIn.current) showToast("You’ve been signed out. Log in to see your matches.");
      wasSignedIn.current = false;
      return;
    }
    wasSignedIn.current = true;
    if (accountLoadedFor.current === userId) return;
    if (accountLoadedFor.current) resetSignedOut();
    accountLoadedFor.current = null;
    let cancelled = false;
    setAccountLoaded(false);
    setAccountError("");
    void (async () => {
      try {
        const [loadedProfile, latestResume] = await Promise.all([request<SavedProfile>("/profile", token), fetchLatestResume(token)]);
        if (cancelled) return;
        accountLoadedFor.current = userId;
        setSavedProfile(loadedProfile);
        setResume(latestResume);
        const kept = keptDraft(userId);
        const fromResume = latestResume?.status === "ready" ? latestResume.profile : null;
        if (loadedProfile.profile) {
          const fromProfile = draftFromProfile(loadedProfile.profile);
          setDraftState(kept?.draft ?? fromProfile);
          setSavedDraft(fromProfile);
          setReviewing(!!kept?.reviewing);
        } else if (fromResume) {
          setDraftState(kept?.reviewing ? kept.draft : draftFromResume(fromResume));
          setReviewing(true);
        } else if (kept) setDraftState(kept.draft);
        setAccountLoaded(true);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof Error && err.cause === 401) void signOutHere();
        else setAccountError(errorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authReady, userId, token, accountAsk, resetSignedOut, keepNeedsProfile, showToast]);

  useEffect(() => {
    if (!accountLoaded || accountLoadedFor.current !== userId) return;
    const unsaved = reviewing || draftChanged(draft, savedDraft);
    writeStored("session", DRAFT_KEY, unsaved ? JSON.stringify({ userId, draft, reviewing } satisfies KeptDraft) : null);
  }, [accountLoaded, userId, draft, savedDraft, reviewing]);

  const profileNow = useRef({ savedProfile, draft, savedDraft, reviewing });
  profileNow.current = { savedProfile, draft, savedDraft, reviewing };
  const takeProfile = useCallback((saved: SavedProfile) => {
    const now = profileNow.current;
    setSavedProfile(saved);
    if (!saved.profile) return;
    const fromProfile = draftFromProfile(saved.profile);
    setSavedDraft(fromProfile);
    const changed = draftChanged(fromProfile, now.savedDraft) && !draftChanged(now.draft, now.savedDraft);
    if (!now.reviewing && (!now.savedProfile?.profile || changed)) setDraftState(fromProfile);
  }, []);
  const refreshProfile = useCallback(async () => {
    if (accountLoadedFor.current) {
      const { data, error } = await (await loadSupabase()).auth.getSession();
      if (error) throw error;
      if (data.session) {
        await Promise.all(saveQueues.current.values());
        while (flyingJobs.current.size) await wait(100);
        if (submitting.current) return;
        const saves = profileSaves.current;
        const moves = movesMade.current;
        const saved = await request<SavedProfile>("/profile", data.session.access_token);
        if (accountLoadedFor.current === data.session.user.id && profileSaves.current === saves && movesMade.current === moves)
          takeProfile(saved);
      } else setSession(null);
    }
  }, [takeProfile]);
  const refreshAfterAway = useCallback(async () => {
    await refreshProfile();
    while (flyingJobs.current.size) await wait(100);
    if (viewNow.current === "jobs" && !(await loadList(null))) throw new Error("The list wasn't refreshed.");
  }, [loadList, refreshProfile]);
  useEffect(() => watchAway(refreshAfterAway), [refreshAfterAway]);
  useEffect(() => {
    const listening = new AbortController();
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "visible") void refreshProfile().catch(() => undefined);
      },
      { signal: listening.signal },
    );
    return () => listening.abort();
  }, [refreshProfile]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 15 · modal open, close
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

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

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 16 · resume upload
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const startUpload = useCallback(
    async (file: File | null, accessToken: string) => {
      const run = ++uploadRun.current;
      openDialog({ kind: "parsing", step: 0 });
      const ticker = setInterval(
        () => setDialog((d) => (d?.kind === "parsing" && d.step < PARSING_STEPS.length - 1 ? { ...d, step: d.step + 1 } : d)),
        prefersReducedMotion() ? 150 : 650,
      );
      try {
        if (file) {
          writeStored("session", UPLOAD_KEY, "sending");
          const form = new FormData();
          form.append("file", file);
          await request("/resume", accessToken, "POST", form);
        }
        writeStored("session", UPLOAD_KEY, "reading");
        let status: ResumeStatus | null = null;
        let missed = 0;
        for (let poll = 0; poll < 120; poll++) {
          await wait(1500);
          if (run !== uploadRun.current) return;
          const current = await currentSession().catch(() => null);
          status = await fetchLatestResume(current?.access_token ?? accessToken).catch((err: unknown) => {
            if (++missed === 5) throw err;
            return null;
          });
          if (status) missed = 0;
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
        setTimeout(() => writeStored("session", UPLOAD_KEY, null), 500);
      }
    },
    [openDialog, closeDialog, showToast, go],
  );

  const onFile = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file || dialog?.kind === "parsing") return;
      const problem = /\.doc$/i.test(file.name)
        ? "That’s an older Word file. Save it as .docx or PDF and choose it again."
        : !/\.(pdf|docx)$/i.test(file.name) && !RESUME_ACCEPT.split(",").includes(file.type)
          ? "That file isn’t a PDF or Word document."
          : file.size === 0
            ? "That file is empty. Choose another."
            : file.size > 10 * 1024 * 1024
              ? "That file is over 10 MB. Try a smaller PDF."
              : null;
      if (problem) {
        showToast(problem);
        return;
      }
      const current = await currentSession().catch(() => session);
      if (!current) {
        pendingWork.current = { kind: "file", file };
        openDialog(signInStart);
        return;
      }
      void startUpload(file, current.access_token);
    },
    [dialog?.kind, session, showToast, openDialog, startUpload],
  );

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 17 · save profile
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Once the profile is saved and its matches queued to be prepared, Jobs opens on Yours and every list loads again, saying
  // the matches are being prepared. If the save fails, the profile page stays with the draft to save again.
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const submitProfile = useCallback(
    async (kind: "create" | "confirm" | "save", accessToken: string | null = token, toSave: Draft = draft) => {
      const problem = !toSave.roles?.length ? "Add at least one role first" : draftProblem(toSave);
      if (problem) {
        if (kind === "create") {
          setFormError(problem);
          if (!toSave.roles?.length) document.getElementById("b-role")?.focus();
        } else showToast(problem);
        return;
      }
      if (!accessToken) {
        pendingWork.current = { kind: "basics", draft: toSave };
        openDialog(signInStart);
        return;
      }
      if (submitting.current) return;
      submitting.current = true;
      setSaving(true);
      const body = profileFromDraft(toSave);
      const confirmed = draftFromProfile(body);
      const run = ++profileSaves.current;
      try {
        const auth = await freshToken(userId, accessToken);
        const latest = kind === "create" ? await request<SavedProfile>("/profile", auth) : null;
        if (run !== profileSaves.current) return;
        if (latest?.profile) {
          takeProfile(latest);
          keepNeedsProfile(false);
          showToast("You already have a profile, so we’ve opened it.");
          return;
        }
        await request("/profile/confirm", auth, "POST", body);
      } catch (err) {
        if (run !== profileSaves.current) return; // a newer save is on its way
        go("profile");
        showToast(err instanceof Error && !(Number(err.cause) >= 500) ? err.message : "We couldn’t save your profile. Please try again.");
        return;
      } finally {
        submitting.current = false;
        setSaving(false);
      }
      if (run !== profileSaves.current) return; // a newer save is on its way
      // Inside the page swap, so the bar the save was made from is still in the old page's picture.
      go("jobs", () => {
        setSavedProfile((s) => ({ profile: body, matches: s?.matches ?? 0 }));
        setSavedDraft(confirmed);
        setDraftState((d) => (draftChanged(d, toSave) ? d : confirmed));
        setReviewing(false);
        keepNeedsProfile(false);
        setMatchesLoadingFor(userId);
        setMatchesLoadingAsk((n) => n + 1);
        setTab("yours");
        setQueryText("");
        setSearchWords("");
      });
      void loadList(null);
    },
    [token, userId, draft, openDialog, go, loadList, showToast, keepNeedsProfile, takeProfile],
  );

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 18 · sign in with Google
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Signing in in another tab reaches this tab as a session change.
  useEffect(() => {
    if (!session || dialog?.kind !== "signin" || dialog.busy) return;
    if (!accountLoaded || accountLoadedFor.current !== session.user.id) return;
    void takeSignInReturn();
    const work = pendingWork.current;
    pendingWork.current = null;
    if (work?.kind === "file") {
      void startUpload(work.file, session.access_token);
      return;
    }
    void closeDialog(() => {
      const basics = work?.kind === "basics" && !savedProfile?.profile;
      if (basics && !resume?.profile) {
        void submitProfile("create", session.access_token);
        return;
      }
      go(basics ? "profile" : "jobs");
      showToast(`Signed in as ${session.user.email}.`);
    });
    // It reads the pending work at the moment the account has loaded.
  }, [session, dialog, accountLoaded]);

  const updateSignIn = useCallback((patch: Partial<SignInState>) => setDialog((d) => (d?.kind === "signin" ? { ...d, ...patch } : d)), []);

  // Back from Google, or from its page with the browser's Back button: the visitor is put back where
  // they were, with their draft. Signed in, the upload or the profile they were saving carries on; if not, sign-in
  // opens again, saying what went wrong, to try again. Log in with no profile, or a resume they've uploaded for one,
  // sends them to Create profile.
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
    void (async () => {
      const signInReturn = await takeSignInReturn();
      if (!signInReturn) {
        if (problem) showToast(problem);
        const upload = session && readStored("session", UPLOAD_KEY);
        if (upload && (upload === "reading" || resume?.status === "parsing")) void startUpload(null, session.access_token);
        else if (upload) {
          writeStored("session", UPLOAD_KEY, null);
          showToast("Your upload was interrupted. Choose your resume again.");
        }
        return;
      }
      const work: PendingWork =
        signInReturn.kind === "file" && signInReturn.file
          ? { kind: "file", file: signInReturn.file }
          : signInReturn.kind === "basics" && !savedProfile?.profile
            ? signInReturn
            : null;
      if (session && signInReturn.kind === "login" && !work && savedProfile && !savedProfile.profile && !resume) {
        go("profile", () => {
          setRestores((n) => n + 1);
          keepNeedsProfile(true);
        });
        nudgeUpload();
        return;
      }
      const settled = !!session && !work;
      if (settled) {
        if (signInReturn.kind === "file") showToast("Signed in. Choose your resume again to upload it.");
        else showToast(`Signed in as ${session.user.email}.`);
      }
      go(
        settled && !savedProfile?.profile ? "profile" : view,
        work?.kind !== "basics" && (savedProfile?.profile || resume?.profile)
          ? undefined
          : () => {
              if (work?.kind === "basics") setDraftState(work.draft);
              setRestores((n) => n + 1);
            },
      );
      if (!session) {
        pendingWork.current = work;
        openDialog({ ...signInStart, error: problem ?? "", fromLogin: signInReturn.kind === "login" });
        return;
      }
      if (work?.kind === "file") void startUpload(work.file, session.access_token);
      else if (work?.kind === "basics") void submitProfile("create", session.access_token, work.draft);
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
        void takeSignInReturn();
        updateSignIn({ busy: false });
      },
      { signal: listening.signal },
    );
    return () => listening.abort();
  }, [updateSignIn]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 19 · infinite scroll
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // While the user's matches are being prepared, Yours keeps the rows it has until it has loaded again, so the list never
  // blinks back to the skeleton.
  const matchingHere = matchesLoading && tab === "yours";

  const canLoadMore = !!list.nextCursor && !list.loading && !list.error && !matchingHere;
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !canLoadMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadList(list.nextCursor);
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [canLoadMore, view, list.nextCursor, loadList]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 20 · seen jobs tracking
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // A card at least half on screen for 800ms counts as seen, once a session. Nothing here touches the cards or waits on
  // the network, so the list never notices; a batch that fails to send is dropped.
  const watchingSeen = view === "jobs" && tab === "yours";
  const seenToken = useRef(readyToken);
  seenToken.current = readyToken;
  const seenBuffer = useRef<string[]>([]);
  // The jobs seen this session (this tab, until it closes), so each one is sent once.
  const [seenJobIds] = useState(() => new Set(JSON.parse(readStored("session", SEEN_KEY) ?? "[]") as string[]));

  const flushSeen = useRef(() => {
    const ids = seenBuffer.current.splice(0);
    const current = seenToken.current;
    if (ids.length === 0 || !current) return;
    // keepalive lets it finish as the page goes away.
    void request("/jobs/seen", current, "POST", { jobIds: ids }, true).catch(() => undefined);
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

  // Watches the top cards while Yours is showing, again as they change.
  const topIds = list.items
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

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 21 · profile save bar
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const setDraft = useCallback((patch: Partial<Draft>) => {
    setDraftState((d) => ({ ...d, ...patch }));
    setFormError("");
  }, []);
  const saveButton = { className: `choose${saving ? " is-busy" : ""}`, "aria-disabled": saving || undefined };
  const retryAccount = () => (authReady && session ? setAccountAsk((n) => n + 1) : window.location.reload());
  const reviewBar = view === "profile" && reviewing && !!session && !dialog;
  const saveBar = view === "profile" && ready && !reviewing && draftChanged(draft, savedDraft) && !dialog;

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 22 · menu items
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const menuItems = signedIn
    ? [
        { label: "Your profile", icon: ProfileIcon, run: () => go("profile") },
        {
          label: "Sign out",
          icon: SignOutIcon,
          run: async () => {
            wasSignedIn.current = false;
            const { error } = await (await loadSupabase()).auth.signOut();
            if (error) await signOutHere();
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
            openDialog({ ...signInStart, fromLogin: true });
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

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 23 · render
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  return (
    <>
      {/* ── header ────────────────────────────────────────────────────────────────────────────────────────────── */}
      <button
        type="button"
        className="skip"
        onClick={() => {
          const page = document.getElementById("view")!;
          page.focus({ preventScroll: true });
          page.scrollIntoView({ block: "start" });
        }}
      >
        Skip to content
      </button>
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
              ) : !accountLoaded ? (
                <span className="avatar" aria-hidden="true">
                  <span />
                </span>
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
      {/* ── hero art, page ────────────────────────────────────────────────────────────────────────────────────── */}
      <main>
        <section
          ref={hero}
          id="hero"
          className="hero"
          data-view={view === "privacy" ? "doc" : view === "how" ? "how" : view === "profile" ? "profile" : "main"}
          dangerouslySetInnerHTML={{ __html: HERO_ART }}
        />
        <div id="view" tabIndex={-1}>
          <Suspense fallback={null}>
            {view === "jobs" && (
              <JobsPage
                ready={ready}
                waiting={!accountLoaded}
                name={name}
                search={search}
                filters={filters}
                onFilters={setFilters}
                totalJobs={stats?.jobs ?? null}
                tab={tab}
                onTab={changeTab}
                counts={accountLoaded ? tabCounts : null}
                items={list.items}
                clickedAt={list.clickedAt}
                matching={matchingHere}
                matchesLoading={matchesLoading}
                leaving={leaving}
                loading={!matchingHere && list.loading && !accountError}
                error={accountError || (!matchingHere && list.error) || null}
                retry={accountError ? retryAccount : retry}
                sentinel={sentinel}
                onApply={applyToJob}
                tailor={tailor}
                onMoveBack={(job) => void moveBack(job, list.clickedAt[job.jobId] ?? null)}
                goProfile={() => go("profile")}
                seeScore={() => {
                  go("profile");
                  nudgeUpload();
                }}
                goHow={() => go("how")}
              />
            )}
            {view === "how" && (
              <HowPage
                stats={stats}
                shortlisted={ready && !matchesLoading ? (savedProfile?.matches ?? 0) : null}
                waiting={!accountLoaded || matchesLoading}
              />
            )}
            {view === "profile" && !accountLoaded && (
              <section className="profile" aria-busy={!accountError}>
                <div className="card">
                  {accountError ? (
                    <div className="notice">
                      <h1 className="title title-sm">We couldn’t load your profile</h1>
                      <p role="alert">{accountError}</p>
                      <button type="button" className="ghost" onClick={retryAccount}>
                        Try again
                      </button>
                    </div>
                  ) : (
                    <>
                      <p className="sr" role="status">
                        Loading your profile
                      </p>
                      <SkeletonRows />
                    </>
                  )}
                </div>
              </section>
            )}
            {view === "profile" && accountLoaded && !hasProfile && (
              <AddProfilePage
                key={restores}
                draft={draft}
                setDraft={setDraft}
                error={formError}
                saving={saving}
                needsProfile={needsProfile}
                onFile={onFile}
                onCreate={() => void submitProfile("create")}
              />
            )}
            {view === "profile" && accountLoaded && hasProfile && (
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
      {/* ── footer ────────────────────────────────────────────────────────────────────────────────────────────── */}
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
      {/* ── profile save bar ──────────────────────────────────────────────────────────────────────────────────── */}
      {(reviewBar || saveBar) && (
        <div className="fbar-wrap" key={reviewBar ? "review" : "save"}>
          <div className="fbar" role="region" aria-label="Actions">
            {reviewBar ? (
              <>
                <span>Looks right?</span>
                {savedProfile?.profile && (
                  <button
                    type="button"
                    className="ghost dark"
                    aria-disabled={saving || undefined}
                    onClick={() => {
                      if (saving) return;
                      setDraftState(savedDraft);
                      setReviewing(false);
                    }}
                  >
                    Discard
                  </button>
                )}
                <button type="button" {...saveButton} onClick={() => void submitProfile("confirm")}>
                  Find my matches
                </button>
              </>
            ) : (
              <>
                <span>You have unsaved changes</span>
                <button
                  type="button"
                  className="ghost dark"
                  aria-disabled={saving || undefined}
                  onClick={() => {
                    if (saving) return;
                    setDraftState(savedDraft);
                    setFormError("");
                  }}
                >
                  Discard
                </button>
                <button type="button" {...saveButton} onClick={() => void submitProfile("save")}>
                  Save and rescore
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {/* ── toast ─────────────────────────────────────────────────────────────────────────────────────────────── */}
      {toast && (
        <div className={`toast${toast.leaving ? " out" : ""}`} role="status" aria-live="polite">
          <span>{toast.text}</span>
        </div>
      )}
      {/* ── modal ─────────────────────────────────────────────────────────────────────────────────────────────── */}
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
              trapTab(event);
            }}
          >
            <div id="modal-body">
              {dialog.kind === "parsing" && <ParsingDialog state={dialog} employers={stats?.employers ?? null} />}
              {dialog.kind === "signin" && (
                <SignInDialog
                  busy={dialog.busy}
                  error={dialog.error}
                  fromLogin={dialog.fromLogin}
                  onGoogle={async () => {
                    // The browser leaves for Google. What the visitor was doing is saved first, so it can carry on when
                    // they're back.
                    updateSignIn({ busy: true, error: "" });
                    await saveSignInReturn(pendingWork.current);
                    // Leaves for Google, which sends the browser back to this page.
                    const { origin, pathname, hash } = window.location;
                    try {
                      const supabase = await loadSupabase();
                      const { error } = await supabase.auth.signInWithOAuth({
                        provider: "google",
                        options: { redirectTo: `${origin}${pathname}${hash}` },
                      });
                      if (error) throw error;
                    } catch {
                      void takeSignInReturn();
                      updateSignIn({ busy: false, error: "We couldn’t sign you in. Refresh the page and try again." });
                    }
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

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// helpers: page switching
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

// Swaps the page with the View Transitions API: the new page dissolves in over the old one and settles (the timings
// are in app.css). Without the API, the new page fades in and rises 8px instead.
function swapPage(update: () => void, top = 0) {
  if (prefersReducedMotion()) {
    showSwapped(update, top);
    return;
  }
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void>; ready: Promise<void> };
  };
  if (doc.startViewTransition) {
    const transition = doc.startViewTransition(() => showSwapped(update, top));
    // A page swap started while another animates skips the first, whose promises then reject: not an error.
    transition.ready.catch(() => {});
    transition.finished.catch(() => {});
    return;
  }
  showSwapped(update, top);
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

function showSwapped(update: () => void, top: number) {
  flushSync(update);
  window.scrollTo(0, top);
}

function preloadPages() {
  Object.values(pageLoaders).forEach((load) => void load());
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// helpers: hero art
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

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

function rippleOnPress(event: PointerEvent) {
  const button = (event.target as Element | null)?.closest?.<HTMLElement>(".choose, .apply, .cta");
  if (!button || button.classList.contains("is-busy") || prefersReducedMotion()) return;
  const box = button.getBoundingClientRect();
  const size = Math.max(box.width, box.height) * 2.2;
  const dot = document.createElement("span");
  dot.className = "ripple";
  dot.setAttribute("aria-hidden", "true");
  dot.style.cssText = `width:${size}px;height:${size}px;left:${event.clientX - box.left - size / 2}px;top:${event.clientY - box.top - size / 2}px`;
  button.appendChild(dot);
  setTimeout(() => dot.remove(), 700);
}

let driftFrame = 0;

function driftArt(event: PointerEvent) {
  const art = event.currentTarget as HTMLElement;
  if (driftFrame || prefersReducedMotion()) return;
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

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// helpers: header menu
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

function menuEntries(menu: HTMLDivElement | null) {
  return [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
}

function focusEntry(event: KeyboardEvent, all: HTMLElement[], to: number) {
  event.preventDefault();
  all[(to + all.length) % all.length]?.focus();
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// helpers: session
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

async function followSession(
  sessionWatch: { started: boolean; stopped: boolean; subscription: { unsubscribe: () => void } | null },
  setSession: (session: Session | null) => void,
  setAuthReady: (ready: boolean) => void,
  setAccountError: (error: string) => void,
) {
  if (sessionWatch.started) return;
  sessionWatch.started = true;
  try {
    const supabase = await loadSupabase();
    if (sessionWatch.stopped) return;
    sessionWatch.subscription = supabase.auth.onAuthStateChange((_event, next) => setSession(next)).data.subscription;
    // Back from Google, this waits for the client to exchange the code for a session.
    const { data: stored, error } = await supabase.auth.getSession();
    if (sessionWatch.stopped) return;
    if (error && hasStoredSession()) throw error;
    setSession(stored.session);
    setAuthReady(true);
  } catch {
    sessionWatch.started = false;
    if (!sessionWatch.stopped) setAccountError("We couldn’t reach ApplyAhead. Check your connection and try again.");
  }
}

async function signOutHere() {
  await (await loadSupabase()).auth.signOut({ scope: "local" });
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// helpers: job lists
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

async function readPage(t: Tab, auth: string | null, words: string, listFilters: Filters, cursor: string | null): Promise<ListPage> {
  // A visitor's More roles is the public feed, newest first, without the jobs they've applied to; their Applied is
  // kept on their device; Yours needs a profile, so it has nothing to load. A user's tabs are their matches.
  const params = new URLSearchParams();
  if (words) params.set("q", words);
  if (cursor) params.set("cursor", cursor);
  // The filters, as the server reads them (server/jobBoards/feed/listFeed.ts).
  for (const code of listFilters.where ?? []) params.append("state", code);
  for (const mode of listFilters.mode ?? []) params.append("mode", mode);
  for (const type of listFilters.type ?? []) params.append("type", type);
  // A user's every tab answers with all three tabs' counts for the words and filters; the visitor feed with its total.
  if (auth && t === "more") {
    // Every other open job, newest first, unscored.
    const others = await request<{ jobs: Job[]; nextCursor: string | null; counts: MatchCounts }>(`/jobs/more?${params}`, auth);
    return { items: others.jobs, clickedAt: {}, nextCursor: others.nextCursor, counts: others.counts };
  } else if (auth) {
    // Yours: every job scored 30+, topped up to 250, best first; Applied: newest applied first.
    const tabPath = t === "clicked" ? "/jobs/applied" : "/jobs/yours";
    const mine = await request<{ matches: Match[]; nextCursor: string | null; counts: MatchCounts }>(`${tabPath}?${params}`, auth);
    const clickedAt = Object.fromEntries(mine.matches.flatMap((m) => (m.appliedAt ? [[m.jobId, m.appliedAt]] : [])));
    return { items: mine.matches, clickedAt, nextCursor: mine.nextCursor, counts: mine.counts };
  } else {
    // Yours and Applied still read the feed, for More roles' count; if that fails, they keep the last one.
    const load = request<{ jobs: Job[]; nextCursor: string | null; total: number }>(`/jobs/more?${params}`);
    const feed = t === "more" ? await load : await load.catch(() => null);
    const clicks = readClicks();
    const applied = new Set(clicks.map(({ job }) => job.jobId));
    const kept = t === "clicked" ? clicks.filter(({ job }) => matchesSearch(job, words) && passesFilters(job, listFilters)) : [];
    return {
      items: t === "more" ? feed!.jobs.filter((job) => !applied.has(job.jobId)) : kept.map((c) => c.job),
      clickedAt: Object.fromEntries(kept.map((c) => [c.job.jobId, c.at])),
      nextCursor: t === "more" ? feed!.nextCursor : null,
      total: feed?.total,
    };
  }
}

// The search rule the server uses too: every word typed is in the title or the company.
function matchesSearch(job: Job, query: string): boolean {
  const text = `${job.title} ${job.company ?? ""}`;
  const words = query
    .slice(0, 300)
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#.&'-]+/u)
    .map((word) => word.replace(/^[.'-]+|[.'-]+$/g, ""))
    .filter(Boolean);
  return [...new Set(words)]
    .slice(0, 8)
    .every((word) => new RegExp(`(^|[^\\p{L}\\p{N}_])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "iu").test(text));
}

function countField(t: Tab): keyof MatchCounts {
  return t === "clicked" ? "applied" : t;
}

function nextVersion(versions: Map<string, number>, jobId: string) {
  const version = (versions.get(jobId) ?? 0) + 1;
  versions.set(jobId, version);
  return version;
}

// "Opened Acme’s job page": where Apply went, without naming any job site.
function openedText(job: Job): string {
  const company = job.company?.trim();
  return company ? `Opened ${company}’s job page` : "Opened the job’s page";
}

const isoNow = () => new Date().toISOString();

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// helpers: profile
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

function keptDraft(userId: string | null): KeptDraft | null {
  const kept = JSON.parse(readStored("session", DRAFT_KEY) ?? "null") as KeptDraft | null;
  return kept?.userId === userId ? kept : null;
}

// Once Add your profile has arrived, brings "Choose your resume" into view and sets it pulsing three times (app.css), so
// the next step is obvious. It takes focus too, so Enter opens the file chooser. Choosing a file stops it.
function nudgeUpload() {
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
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// helpers: tab visibility
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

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
