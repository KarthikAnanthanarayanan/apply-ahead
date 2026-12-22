import {
  lazy,
  StrictMode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentType,
  type MouseEvent,
} from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Session } from "@supabase/supabase-js";
import { errorMessage, request } from "./api/client";
import { isMatch, type Job, type MatchCounts, type Stats, type Tab } from "./api/jobs";
import { fetchLatestResume, type ConfirmedProfile, type ResumeStatus, type SavedProfile } from "./api/profile";
import { HERO_ART } from "./pages/jobs/components/heroArt";
import { ChevronIcon, CreateProfileIcon, LogInIcon, LogoIcon, ProfileIcon, SignOutIcon, StarIcon } from "./pages/jobs/components/Icons";
import { ModalBox, SignInModal, type SignInProps } from "./pages/auth/components/SignInModal";
import {
  initialsOf,
  joinPages,
  matchesSearch,
  openedText,
  passesFilters,
  readPage,
  unloadedList,
  withJob,
  type Filters,
  type JobList,
  type ListPage,
} from "./pages/jobs/helpers/filters";
import {
  bumpCount,
  cardOf,
  closeUp,
  flyCard,
  listen,
  nudgeUpload,
  swapPage,
  useSeenJobs,
  useToast,
  viewFromHash,
  wait,
  watchAway,
  whenNear,
  whenShown,
  type View,
} from "./pages/jobs/helpers/page";
import { followPointer, placeClimber, playHero } from "./pages/info/helpers/cinematicIntro";
import { tailoredJobs } from "./pages/jobs/components/TailorModal";
import {
  draftChanged,
  draftFromProfile,
  draftFromResume,
  draftProblem,
  EMPTY_PROFILE,
  fileProblem,
  keepDraft,
  keptDraft,
  profileFromDraft,
  waitForResume,
} from "./pages/auth/helpers/draft";
import { ParsingModal } from "./pages/auth/components/ParsingModal";
import {
  callbackProblem,
  clearCallbackAddress,
  currentSession,
  followSession,
  freshToken,
  goToGoogle,
  hasStoredSession,
  loadSupabase,
  mayBeSignedIn,
  type PendingWork,
  saveSignInReturn,
  searchBeforeSignIn,
  signInCallback,
  signOutHere,
  takeSignInReturn,
} from "./pages/auth/helpers/auth";
import { readClicks, saveClick } from "./pages/auth/helpers/storage";
import { JobsPage, SkeletonRows, TryAgain } from "./pages/jobs/view/JobsPage";
import "./pages/jobs/view/app.css";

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
//   helpers: page switching, hero art, session, job lists, profile
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// lazy pages (pages where the code is only downlaoded when you open them)
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

// Jobs comes with the page and the others load when first opened, or once the page has settled, so they're there in time
const pageLoaders = {
  how: () => import("./pages/info/view/HowPage").then((file) => file.HowPage),
  privacy: () => import("./pages/info/view/PrivacyPage").then((file) => file.PrivacyPage),
  add: () => import("./pages/auth/view/AddProfilePage").then((file) => file.AddProfilePage),
  profile: () => import("./pages/auth/view/ProfilePage").then((file) => file.ProfilePage),
};

// lazy requires something likke deetufalt:/// and after clicking, we then lazily ipirot code from each file to then render it and lazy will take care of all that
function lazyPage<Props>(load: () => Promise<ComponentType<Props>>) {
  return lazy(() =>
    load().then(
      (page) => ({ default: page }),
      () => ({ default: PageNotLoaded }),
    ),
  );
}

const HowPage = lazyPage(pageLoaders.how);
const PrivacyPage = lazyPage(pageLoaders.privacy);
const AddProfilePage = lazyPage(pageLoaders.add);
const ProfilePage = lazyPage(pageLoaders.profile);

function preloadPages() {
  Object.values(pageLoaders).forEach((load) => void load());
}

function PageNotLoaded() {
  return (
    <section className="profile">
      <div className="card">
        <TryAgain
          title="We couldn’t load this page"
          text="Check your connection and try again."
          onTryAgain={() => window.location.reload()}
        />
      </div>
    </section>
  );
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// types, storage keys
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

type SignInState = { kind: "signin" } & Pick<SignInProps, "busy" | "error" | "fromLogin">;
type Modal = { kind: "parsing" } | SignInState;

const signInStart = { kind: "signin" as const, busy: false, error: "" };

// save something or error
type SaveResult = { ok: true } | { ok: false; error: string };

function nextVersion(versions: Map<string, number>, jobId: string) {
  const version = (versions.get(jobId) ?? 0) + 1;
  versions.set(jobId, version);
  return version;
}

const isoNow = () => new Date().toISOString();

function App() {
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 1 · routing
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const [view, setView] = useState<View>(() => viewFromHash(window.location.hash));
  const viewTo = useRef(view);
  const viewScroll = useRef<Partial<Record<View, number>>>({});

  const showView = useCallback((next: View, top?: number, alsoChange?: () => void) => {
    viewScroll.current[viewTo.current] = window.scrollY;
    viewTo.current = next;
    swapPage(() => {
      alsoChange?.();
      setView(next);
    }, top);
  }, []);

  useEffect(() => {
    window.history.replaceState({ view: viewTo.current }, "", `#${viewTo.current}`);
    return listen(window, "popstate", () => {
      const next = viewFromHash(window.location.hash);
      if (next !== viewTo.current) showView(next, viewScroll.current[next]);
    });
  }, [showView]);

  // this is what switches tabs where go is the onclick (alsoChange is for 2 changes)
  const go = useCallback(
    (next: View, alsoChange?: () => void) => {
      if (window.location.hash !== `#${next}`) window.history.pushState({ view: next }, "", `#${next}`);
      if (next === viewTo.current && !alsoChange) {
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      showView(next, 0, alsoChange);
    },
    [showView],
  );

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 2 · state
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(() => !mayBeSignedIn());
  const [accountLoaded, setAccountLoaded] = useState(() => !mayBeSignedIn());
  const [accountError, setAccountError] = useState("");
  const [accountAsk, setAccountAsk] = useState(0);
  const [savedProfile, setSavedProfile] = useState<SavedProfile | null>(null);
  const [resume, setResume] = useState<ResumeStatus | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [draft, setDraftState] = useState<ConfirmedProfile>(() => keptDraft(null)?.draft ?? EMPTY_PROFILE);
  const [savedDraft, setSavedDraft] = useState<ConfirmedProfile>(EMPTY_PROFILE); // the saved profile, to tell what's changed
  const [formError, setFormError] = useState("");
  const [modal, setModal] = useState<Modal | null>(null);
  const [modalClosing, setModalClosing] = useState(false);
  const [keptSearch] = useState(searchBeforeSignIn);
  const [tab, setTab] = useState<Tab>(accountLoaded ? "more" : "yours");
  const [tabFor, setTabFor] = useState<boolean | null>(null);
  const [query, setQueryText] = useState(keptSearch?.words ?? "");
  const [searchWords, setSearchWords] = useState(keptSearch?.words ?? ""); // the keywords the lists are filtered by: the box's, once Enter is pressed
  const [filters, setFilters] = useState<Filters>(keptSearch?.filters ?? {});
  const [stats, setStats] = useState<Stats | null>(null);
  const [restores, setRestores] = useState(0); // drafts put back after signing in: the profile page starts afresh with each

  const pendingWork = useRef<PendingWork>(null);
  const uploadRun = useRef(0);
  const profileSaves = useRef(0); // each save of the profile, so only the latest one's failure rolls it back

  const token = session?.access_token ?? null;
  const userId = session?.user.id ?? null;
  const signedIn = !!session;
  const ready = !!session && !!savedProfile?.profile;
  const readyToken = ready ? token : null; // signed in with a confirmed profile: the tabs list the user's matches
  const hasProfile = !!session && (!!savedProfile?.profile || reviewing);
  const userMetadata = session?.user.user_metadata;
  const name = (userMetadata?.full_name as string | undefined) ?? (userMetadata?.name as string | undefined) ?? "";

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 3 · profile dropdown
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const [menuOpen, setMenuOpen] = useState(false);

  // while the avatar menu is open, a click outside closes it
  useEffect(() => {
    if (!menuOpen) return;
    return listen(
      document,
      "click",
      (event) => {
        if (!(event.target as Element).closest?.("#pmenu, #cta, #avatar")) setMenuOpen(false);
      },
      { capture: true },
    );
  }, [menuOpen]);

  // Signing in or out swaps the button the menu hangs from.
  useEffect(() => setMenuOpen(false), [signedIn]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 4 · hero art
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Each page's art plays its intro on every visit, once the tab is visible; the first visit in a session also gets the
  // cinematic intro (info/helpers/cinematicIntro). Why you’re ahead ends its intro itself, once its pipeline's last badge pops.
  const climb = ready || !accountLoaded ? 0.78 : hasProfile ? 0.6 : 0.42; // where the climber walks to on the profile pages
  const hero = useRef<HTMLElement>(null);
  const climbNow = useRef(climb);
  climbNow.current = climb;
  const viewNow = useRef(view);
  viewNow.current = view;

  // A press on a main button sends a soft ripple out from where it was touched; with a fine pointer, the artwork drifts a
  // few pixels towards it.
  useEffect(() => followPointer(hero.current!), []);

  useEffect(() => playHero(hero.current!, view, climbNow, viewNow), [view]);

  // The profile was confirmed while the page was open: the climber steps to the new point.
  useEffect(() => {
    if (view === "profile") placeClimber(hero.current!, climb, false);
  }, [climb, view]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 6 · session
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // The signed-in session, if any. A visitor with nothing stored is known to be signed out at once, without loading the
  // Supabase client; it loads when a session may exist, or when one appears from signing in on another tab.
  useEffect(() => followSession(setSession, () => setAuthReady(true), setAccountError), []);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 7 · toasts
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const { toast, showToast } = useToast();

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
    if (tabFor !== null || tab === "yours") setTab(ready ? "yours" : "more");
  }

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
  const flyingJobs = useRef(new Set<string>());
  const movesMade = useRef(0);

  const [heldKey, setHeldKey] = useState(listsKey);
  if (heldKey !== listsKey) {
    setHeldKey(listsKey);
    setLists({});
    setMatchCounts(null);
    setFeedTotal(null);
  }

  // Waits until every Apply and Move back has been saved and no card is flying.
  const movesSettled = useCallback(async () => {
    await Promise.all(saveQueues.current.values());
    while (flyingJobs.current.size) await wait(100);
  }, []);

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
        // A refresh reads as many rows as are on screen. A job moved meanwhile starts it again.
        while (!page || (refresh && page.nextCursor && page.items.length < shown.items.length)) {
          await movesSettled();
          if (replaced()) return true;
          if (moves !== movesMade.current) page = null;
          moves = movesMade.current;
          const next = await readPage(t, auth, words, listFilters, page ? page.nextCursor : cursor);
          if (replaced()) return true;
          const moved = moves !== movesMade.current || flyingJobs.current.size > 0;
          page = moved ? null : joinPages(page, next);
        }
        const read = page;
        setList(t, (was) => {
          const { items, clickedAt, nextCursor } = joinPages(cursor ? was : null, read);
          return { items, clickedAt, nextCursor, loading: false, error: "", loaded: true };
        });
        if (!auth) setVisitorApplied(readClicks().length);
        if (read.counts) setMatchCounts(read.counts);
        if (read.total !== undefined) setFeedTotal(read.total);
        return true;
      } catch (err) {
        if (!replaced()) setList(t, (was) => ({ ...was, loading: false, error: refresh ? was.error : errorMessage(err) }));
        return false;
      }
    },
    [setList, movesSettled],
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
  const lastCounts = useRef<MatchCounts | null>(null);
  const tabCounts = useMemo<MatchCounts | null>(() => {
    if (listOwner !== "v") return matchCounts ?? lastCounts.current;
    const passes = (job: Job) => passesFilters(job, filters) && matchesSearch(job, searchWords);
    const applied = visitorApplied && readClicks().filter(({ job }) => passes(job)).length;
    let more = lastCounts.current?.more ?? 0;
    if (lists.more?.loaded && !lists.more.nextCursor) more = lists.more.items.length;
    else if (feedTotal !== null) more = Math.max(0, feedTotal - applied);
    return { yours: 0, more, applied };
  }, [listOwner, filters, searchWords, matchCounts, feedTotal, visitorApplied, lists.more]);
  lastCounts.current = tabCounts;

  const retry = useCallback(() => {
    void loadList(list.items.length ? list.nextCursor : null);
    setMatchesLoadingAsk((n) => n + 1);
  }, [list, loadList]);

  // Moves a job from one tab's list to another's, if it passes the search and filters there, and the counts follow.
  const moveJob = useCallback(
    (job: Job, from: Tab, to: Tab, appliedAt?: string) => {
      const { who, words, filters: on } = listContext.current;
      const passes = matchesSearch(job, words) && passesFilters(job, on);
      movesMade.current++;
      setList(from, (l) => ({ ...l, items: l.items.filter((item) => item.jobId !== job.jobId) }));
      if (passes) setList(to, (l) => withJob(l, to, job, appliedAt));
      if (who === "v") {
        const change = to === "applied" ? 1 : from === "applied" ? -1 : 0;
        setVisitorApplied((n) => Math.max(0, n + change));
        return;
      }
      const change = to === "yours" ? 1 : from === "yours" ? -1 : 0;
      setSavedProfile((s) => s && { ...s, matches: Math.max(0, s.matches + change) });
      if (passes) setMatchCounts((c) => c && { ...c, [from]: Math.max(0, c[from] - 1), [to]: c[to] + 1 });
    },
    [setList],
  );

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 13 · apply, move back
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Every move shows at once; its request runs behind it, one job's requests in order. When one fails and nothing has
  // moved the job since, the job goes back where it was and the toast says why.
  const moveVersions = useRef(new Map<string, number>()); // each job's latest move

  const saveApplied = useCallback(
    (job: Job, applied: boolean): Promise<SaveResult> => {
      movesMade.current++;
      if (!readyToken) {
        const saved = saveClick(job, applied);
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

  // A request failed: the job goes from the tab it was moved to (went) back to the one it came from (back), unless it
  // has been moved again since. A card on screen flies to its old tab; a card coming back glides in from where it went.
  const rollBack = useCallback(
    async (job: Job, version: number, error: string, went: Tab, back: Tab, appliedAt?: string) => {
      if (moveVersions.current.get(job.jobId) !== version) return;
      showToast(error);
      const shown = cardOf(job.jobId);
      if (shown) {
        flyingJobs.current.add(job.jobId);
        await flyCard(shown, "to", back);
        flyingJobs.current.delete(job.jobId);
        if (moveVersions.current.get(job.jobId) !== version) {
          shown.style.visibility = "";
          return;
        }
      }
      closeUp(() => moveJob(job, went, back, appliedAt));
      const returned = shown ? null : cardOf(job.jobId);
      if (returned) await flyCard(returned, "from", went);
    },
    [moveJob, showToast],
  );

  const moveToApplied = useCallback(
    async (job: Job) => {
      const from: Tab = isMatch(job) ? "yours" : "more";
      const version = nextVersion(moveVersions.current, job.jobId);
      const appliedAt = isoNow();
      flyingJobs.current.add(job.jobId);
      const saving = saveApplied(job, true);
      await wait(150);
      if (await whenShown()) await wait(350);
      const card = cardOf(job.jobId);
      if (card) await flyCard(card, "to", "applied");
      flyingJobs.current.delete(job.jobId);
      closeUp(() => moveJob(job, from, "applied", appliedAt));
      bumpCount("applied");
      showToast(`${openedText(job)}. Saved to Applied.`);
      const result = await saving;
      if (!result.ok) await rollBack(job, version, result.error, "applied", from);
    },
    [saveApplied, moveJob, showToast, rollBack],
  );

  // Runs in Apply's click (or middle click): the link opens the job's page whatever happens here. On Applied it only
  // opens the page again.
  const applyToJob = useCallback(
    (job: Job) => {
      if (tab === "applied") {
        showToast(`${openedText(job)} again.`);
        return;
      }
      if (flyingJobs.current.has(job.jobId)) return;
      void moveToApplied(job);
    },
    [tab, moveToApplied, showToast],
  );

  // Move back: the card slides out of Applied to Yours when it has a score, or More roles when it doesn't.
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
  const moveBack = useCallback(
    async (job: Job, appliedAt: string | null) => {
      if (tab !== "applied" || flyingJobs.current.has(job.jobId)) return;
      const to: Tab = isMatch(job) ? "yours" : "more";
      const version = nextVersion(moveVersions.current, job.jobId);
      flyingJobs.current.add(job.jobId);
      const saving = saveApplied(job, false);
      setLeaving((s) => new Set(s).add(job.jobId));
      await wait(200);
      flyingJobs.current.delete(job.jobId);
      setLeaving((s) => new Set([...s].filter((id) => id !== job.jobId)));
      closeUp(() => moveJob(job, "applied", to));
      showToast("Moved back to your jobs.");
      const result = await saving;
      if (!result.ok) await rollBack(job, version, result.error, to, "applied", appliedAt ?? isoNow());
    },
    [tab, saveApplied, moveJob, showToast, rollBack],
  );

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 14 · account: load, sign out, refresh
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const resetSignedOut = useCallback(() => {
    uploadRun.current++;
    profileSaves.current++;
    tailoredJobs.clear();
    forgetSeenJobs();
    setModal((current) => (current?.kind === "parsing" ? null : current));
    setSavedProfile(null);
    setResume(null);
    setReviewing(false);
    setDraftState(EMPTY_PROFILE);
    setSavedDraft(EMPTY_PROFILE);
    setQueryText("");
    setSearchWords("");
    setFilters({});
  }, []);

  // Signed in: loads the profile, or the newest parsed resume to review.
  const accountLoadedFor = useRef<string | null>(null);
  const wasSignedIn = useRef(hasStoredSession());
  useEffect(() => {
    if (!authReady) return;
    if (!userId || !token) {
      if (accountLoadedFor.current) resetSignedOut();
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
  }, [authReady, userId, token, accountAsk, resetSignedOut, showToast]);

  useEffect(() => {
    if (!accountLoaded || accountLoadedFor.current !== userId) return;
    const unsaved = reviewing || draftChanged(draft, savedDraft);
    keepDraft(unsaved ? { userId, draft, reviewing } : null);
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
    if (!accountLoadedFor.current) return;
    const { data, error } = await (await loadSupabase()).auth.getSession();
    if (error) throw error;
    if (!data.session) {
      setSession(null);
      return;
    }
    await movesSettled();
    if (submitting.current) return;
    const saves = profileSaves.current;
    const moves = movesMade.current;
    const saved = await request<SavedProfile>("/profile", data.session.access_token);
    const sameUser = accountLoadedFor.current === data.session.user.id;
    if (sameUser && profileSaves.current === saves && movesMade.current === moves) takeProfile(saved);
  }, [takeProfile, movesSettled]);

  // Back on the tab, the profile is read again; after half an hour away, so is the list.
  useEffect(() => {
    const refreshAll = async () => {
      await refreshProfile();
      await movesSettled();
      if (viewNow.current === "jobs" && !(await loadList(null))) throw new Error("The list wasn't refreshed.");
    };
    return watchAway(refreshAll, () => void refreshProfile().catch(() => undefined));
  }, [loadList, refreshProfile, movesSettled]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 15 · modal open, close
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const openModal = useCallback((next: Modal) => {
    setModalClosing(false);
    setModal(next);
  }, []);

  const closeModal = useCallback(async (after?: () => void) => {
    uploadRun.current++;
    setModalClosing(true);
    await wait(180);
    setModal(null);
    setModalClosing(false);
    if (after) after();
    else pendingWork.current = null;
  }, []);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 16 · resume upload
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const startUpload = useCallback(
    async (file: File | null, accessToken: string) => {
      const run = ++uploadRun.current;
      const replaced = () => run !== uploadRun.current;
      openModal({ kind: "parsing" });
      try {
        if (file) {
          const form = new FormData();
          form.append("file", file);
          await request("/resume", accessToken, "POST", form);
        }
        const read = await waitForResume(accessToken, replaced);
        if (!read) return;
        const parsed = read.status === "failed" ? null : read.profile;
        if (!parsed) {
          void closeModal(() => showToast("We couldn’t read that resume. Try another file."));
          return;
        }
        const review = () => {
          setResume(read);
          setDraftState(draftFromResume(parsed));
          setReviewing(true);
        };
        void closeModal(() => go("profile", review));
      } catch (err) {
        if (!replaced()) void closeModal(() => showToast(errorMessage(err)));
      }
    },
    [openModal, closeModal, showToast, go],
  );

  const onFile = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file || modal?.kind === "parsing") return;
      const problem = fileProblem(file);
      if (problem) {
        showToast(problem);
        return;
      }
      const current = await currentSession().catch(() => session);
      if (!current) {
        pendingWork.current = { kind: "file", file };
        openModal(signInStart);
        return;
      }
      void startUpload(file, current.access_token);
    },
    [modal?.kind, session, showToast, openModal, startUpload],
  );

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 17 · save profile
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Once the profile is saved and its matches queued to be prepared, Jobs opens on Yours and every list loads again, saying
  // the matches are being prepared. If the save fails, the profile page stays with the draft to save again.
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const submitProfile = useCallback(
    async (kind: "create" | "confirm" | "save", accessToken: string | null = token, toSave: ConfirmedProfile = draft) => {
      const problem = !toSave.wanted_roles.length ? "Add at least one role first" : draftProblem(toSave);
      if (problem) {
        if (kind === "create") {
          setFormError(problem);
          if (!toSave.wanted_roles.length) document.getElementById("b-role")?.focus();
        } else showToast(problem);
        return;
      }
      if (!accessToken) {
        pendingWork.current = { kind: "basics", draft: toSave };
        openModal(signInStart);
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
      go("jobs", () => {
        setSavedProfile((s) => ({ profile: body, matches: s?.matches ?? 0 }));
        setSavedDraft(confirmed);
        setDraftState((d) => (draftChanged(d, toSave) ? d : confirmed));
        setReviewing(false);
        setMatchesLoadingFor(userId);
        setMatchesLoadingAsk((n) => n + 1);
        setTab("yours");
        setQueryText("");
        setSearchWords("");
      });
      void loadList(null);
    },
    [token, userId, draft, openModal, go, loadList, showToast, takeProfile],
  );

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 18 · sign in with Google
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // Signing in in another tab reaches this tab as a session change.
  useEffect(() => {
    if (!session || modal?.kind !== "signin" || modal.busy) return;
    if (!accountLoaded || accountLoadedFor.current !== session.user.id) return;
    void takeSignInReturn();
    const work = pendingWork.current;
    pendingWork.current = null;
    if (work?.kind === "file") {
      void startUpload(work.file, session.access_token);
      return;
    }
    void closeModal(() => {
      const basics = work?.kind === "basics" && !savedProfile?.profile;
      if (basics && !resume?.profile) {
        void submitProfile("create", session.access_token);
        return;
      }
      go(basics ? "profile" : "jobs");
      showToast(`Signed in as ${session.user.email}.`);
    });
    // It reads the pending work at the moment the account has loaded.
  }, [session, modal, accountLoaded]);

  const updateSignIn = useCallback((patch: Partial<SignInState>) => setModal((d) => (d?.kind === "signin" ? { ...d, ...patch } : d)), []);

  // Back from Google, or from its page with the browser's Back button: the visitor is put back where
  // they were, with their draft. Signed in, the upload or the profile they were saving carries on; if not, sign-in
  // opens again, saying what went wrong, to try again. Log in with no profile, or a resume they've uploaded for one,
  // sends them to Create profile.
  const returnChecked = useRef(false);
  useEffect(() => {
    if (!accountLoaded || returnChecked.current) return;
    returnChecked.current = true;
    const problem = callbackProblem(signInCallback, !!session);
    clearCallbackAddress();
    void (async () => {
      const signInReturn = await takeSignInReturn();
      if (!signInReturn) {
        if (problem) showToast(problem);
        if (session && resume?.status === "parsing") void startUpload(null, session.access_token);
        return;
      }
      let work: PendingWork = null;
      if (signInReturn.kind === "file" && signInReturn.file) work = { kind: "file", file: signInReturn.file };
      if (signInReturn.kind === "basics" && !savedProfile?.profile) work = signInReturn;
      const basics = work?.kind === "basics" ? work.draft : null;
      const putBack = () => {
        if (basics) setDraftState(basics);
        setRestores((n) => n + 1);
      };

      if (session && signInReturn.kind === "login" && savedProfile && !savedProfile.profile && !resume) {
        go("profile", putBack);
        nudgeUpload();
        return;
      }
      const settled = !!session && !work;
      if (settled && signInReturn.kind === "file") showToast("Signed in. Choose your resume again to upload it.");
      else if (settled) showToast(`Signed in as ${session.user.email}.`);

      const onProfilePage = !!savedProfile?.profile || !!resume?.profile;
      go(settled && !savedProfile?.profile ? "profile" : view, basics || !onProfilePage ? putBack : undefined);
      if (!session) {
        pendingWork.current = work;
        openModal({ ...signInStart, error: problem ?? "", fromLogin: signInReturn.kind === "login" });
        return;
      }
      if (work?.kind === "file") void startUpload(work.file, session.access_token);
      else if (work?.kind === "basics") void submitProfile("create", session.access_token, work.draft);
    })();
    // Runs once, when the first load is done; it reads the page's state at that moment.
  }, [accountLoaded]);

  // Back from the provider's page out of the browser's page cache: the buttons work again, and nothing waits for a return.
  useEffect(
    () =>
      listen<PageTransitionEvent>(window, "pageshow", (event) => {
        if (!event.persisted) return;
        void takeSignInReturn();
        updateSignIn({ busy: false });
      }),
    [updateSignIn],
  );

  // The browser leaves for Google. What the visitor was doing is saved first, so it can carry on when they're back.
  const continueWithGoogle = async () => {
    updateSignIn({ busy: true, error: "" });
    await saveSignInReturn(pendingWork.current, searchWords, filters);
    try {
      await goToGoogle();
    } catch {
      void takeSignInReturn();
      updateSignIn({ busy: false, error: "We couldn’t sign you in. Refresh the page and try again." });
    }
  };

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 19 · infinite scroll
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // While the user's matches are being prepared, Yours keeps the rows it has until it has loaded again, so the list never
  // blinks back to the skeleton.
  const matchingHere = matchesLoading && tab === "yours";

  const canLoadMore = !!list.nextCursor && !list.loading && !list.error && !matchingHere;
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!sentinel.current || !canLoadMore) return;
    return whenNear(sentinel.current, () => void loadList(list.nextCursor));
  }, [canLoadMore, view, list.nextCursor, loadList]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 20 · seen jobs tracking
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // The top 20 of Yours count as seen once they've been on screen, so the user's matches can learn from them.
  const topIds = list.items.slice(0, 20).map((item) => item.jobId);
  const forgetSeenJobs = useSeenJobs(readyToken, onJobs && tab === "yours", topIds);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 21 · profile save bar
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const setDraft = useCallback((patch: Partial<ConfirmedProfile>) => {
    setDraftState((d) => ({ ...d, ...patch }));
    setFormError("");
  }, []);
  const retryAccount = () => (authReady && session ? setAccountAsk((n) => n + 1) : window.location.reload());
  const reviewBar = view === "profile" && reviewing && !!session && !modal;
  const saveBar = view === "profile" && ready && !reviewing && draftChanged(draft, savedDraft) && !modal;
  const discard = () => {
    if (saving) return;
    setDraftState(savedDraft);
    setReviewing(false);
    setFormError("");
  };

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
            openModal({ ...signInStart, fromLogin: true });
          },
        },
        { label: "Create profile", icon: CreateProfileIcon, run: () => go("profile") },
      ];
  const linkTo = (page: View) => ({
    href: `#${page}`,
    onClick: (event: MouseEvent) => {
      event.preventDefault();
      go(page);
    },
  });
  const navButton = (page: View) => ({
    type: "button" as const,
    className: "link",
    "data-current": view === page ? "page" : "false",
    onClick: () => go(page),
  });
  const menuButton = {
    type: "button" as const,
    "data-expanded": menuOpen,
    onClick: () => setMenuOpen((was) => !was),
  };

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 23 · render
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  return (
    <>
      {/* ── header ────────────────────────────────────────────────────────────────────────────────────────────── */}
      <header className="hdr">
        <div className="top">
          <a {...linkTo("jobs")} className="brand" id="home">
            <LogoIcon />
            <span className="brand-name">ApplyAhead</span>
          </a>
          <div className="navr">
            <nav className="links">
              <button {...navButton("jobs")} id="nav-jobs">
                Jobs
              </button>
              <button {...navButton("how")} id="nav-how">
                <StarIcon />
                <span>Why you’re ahead</span>
              </button>
            </nav>
            <div className="pmenu-wrap">
              {signedIn ? (
                <button {...menuButton} className="avatar" id="avatar" data-current={view === "profile" ? "page" : "false"}>
                  <span>{initialsOf(name, "Y")}</span>
                </button>
              ) : !accountLoaded ? (
                <span className="avatar">
                  <span />
                </span>
              ) : (
                <button {...menuButton} className="cta pbtn" id="cta">
                  Profile
                  <ChevronIcon />
                </button>
              )}
              {menuOpen && (
                <div className="pmenu" id="pmenu">
                  {menuItems.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      className="pmenu-item"
                      onClick={() => {
                        setMenuOpen(false);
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
        <div id="view">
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
              <section className="profile" data-busy={!accountError}>
                <div className="card">
                  {accountError ? (
                    <TryAgain title="We couldn’t load your profile" text={accountError} onTryAgain={retryAccount} />
                  ) : (
                    <SkeletonRows />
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
                needsProfile={signedIn}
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
        <nav>
          <a {...linkTo("privacy")} className="flink">
            Privacy Policy
          </a>
        </nav>
        <p>© 2026 ApplyAhead</p>
      </footer>
      {/* ── profile save bar ──────────────────────────────────────────────────────────────────────────────────── */}
      {(reviewBar || saveBar) && (
        <div className="fbar-wrap" key={reviewBar ? "review" : "save"}>
          <div className="fbar">
            <span>{reviewBar ? "Looks right?" : "You have unsaved changes"}</span>
            {savedProfile?.profile && (
              <button type="button" className="ghost dark" onClick={discard}>
                Discard
              </button>
            )}
            <button
              type="button"
              className={`choose${saving ? " is-busy" : ""}`}
              onClick={() => void submitProfile(reviewBar ? "confirm" : "save")}
            >
              {reviewBar ? "Find my matches" : "Save and rescore"}
            </button>
          </div>
        </div>
      )}
      {/* ── toast ─────────────────────────────────────────────────────────────────────────────────────────────── */}
      {toast && (
        <div className={`toast${toast.leaving ? " out" : ""}`}>
          <span>{toast.text}</span>
        </div>
      )}
      {/* ── modal ─────────────────────────────────────────────────────────────────────────────────────────────── */}
      {modal && (
        <ModalBox kind={modal.kind} closing={modalClosing} onClose={modal.kind === "parsing" ? null : () => void closeModal()}>
          {modal.kind === "parsing" ? (
            <ParsingModal />
          ) : (
            <SignInModal
              busy={modal.busy}
              error={modal.error}
              fromLogin={modal.fromLogin}
              onGoogle={() => void continueWithGoogle()}
              onClose={() => void closeModal()}
            />
          )}
        </ModalBox>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
