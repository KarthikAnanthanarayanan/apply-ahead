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
import { fetchLatestResume, uploadResume, type ConfirmedProfile, type ResumeStatus, type SavedProfile } from "./api/profile";
import { HERO_ART } from "./pages/jobs/components/heroArt";
import { ChevronIcon, CreateProfileIcon, LogInIcon, LogoIcon, ProfileIcon, SignOutIcon, StarIcon } from "./pages/jobs/components/Icons";
import { ModalBox, SignInModal } from "./pages/auth/components/SignInModal";
import {
  initialsOf,
  joinPages,
  matchesSearch,
  openedText,
  passesFilters,
  readPage,
  unloadedList,
  useSearch,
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
  inOrder,
  listen,
  nextVersion,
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
import { readClicks, saveClick, saveClicks } from "./pages/auth/helpers/storage";
import { JobsPage, SkeletonRows, TryAgain } from "./pages/jobs/view/JobsPage";
import "./pages/jobs/view/app.css";

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// App.tsx
//
//   lazy pages, types
//   App
//      1 · routing
//      2 · state
//      3 · profile dropdown
//      4 · hero art
//      5 · session
//      6 · toasts
//      7 · stats, preload, page title
//      8 · jobs tab, search, filters
//      9 · job lists
//     10 · matches loading
//     11 · tab counts, moving jobs
//     12 · apply, move back
//     13 · account: load, sign out, refresh
//     14 · modal open, close
//     15 · resume upload
//     16 · save profile
//     17 · sign in with Google
//     18 · infinite scroll
//     19 · seen jobs tracking
//     20 · profile save bar
//     21 · menu items
//     22 · render
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// lazy pages (pages where the code is only downloaded when you open them)
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

const pageLoaders = {
  how: () => import("./pages/info/view/HowPage").then((file) => file.HowPage),
  privacy: () => import("./pages/info/view/PrivacyPage").then((file) => file.PrivacyPage),
  add: () => import("./pages/auth/view/AddProfilePage").then((file) => file.AddProfilePage),
  profile: () => import("./pages/auth/view/ProfilePage").then((file) => file.ProfilePage),
};

// before 4s of site loading, lazyload by only downloading current file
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

// after 4s of site loading, preload as code will be downloaded
function preloadPages() {
  Object.values(pageLoaders).forEach((load) => void load());
  void loadSupabase().catch(() => {});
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
// types
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

// the two modal state shapes for reading your resume AND google sign in
type Modal = { kind: "parsing" } | { kind: "signin"; busy?: boolean; error?: string; fromLogin?: boolean };

function App() {
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 1 · routing
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const [view, setView] = useState<View>(() => viewFromHash(window.location.hash));
  const viewTo = useRef(view); // the page they're on, or on their way to
  const viewScroll = useRef<Partial<Record<View, number>>>({});

  // shows a page and remembers how far down the last one was scrolled
  const showView = useCallback((next: View, top?: number, alsoChange?: () => void) => {
    viewScroll.current[viewTo.current] = window.scrollY;
    viewTo.current = next;
    swapPage(() => {
      alsoChange?.();
      setView(next);
    }, top);
  }, []);

  // the browser's Back and Forward buttons change page, at the scroll position it was left at
  useEffect(() => {
    window.history.replaceState({ view: viewTo.current }, "", `#${viewTo.current}`);
    return listen(window, "popstate", () => {
      const next = viewFromHash(window.location.hash);
      if (next !== viewTo.current) showView(next, viewScroll.current[next]);
    });
  }, [showView]);

  // this is what switches pages where go is the onclick (alsoChange is for 2 changes at once)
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
  // the saved profile in the form's shape, to tell what they've changed
  const savedDraft = useMemo(
    () => (savedProfile?.profile ? draftFromProfile(savedProfile.profile) : EMPTY_PROFILE),
    [savedProfile?.profile],
  );
  const [formError, setFormError] = useState("");
  const [modal, setModal] = useState<Modal | null>(null);
  const [modalClosing, setModalClosing] = useState(false);
  const [keptSearch] = useState(searchBeforeSignIn);
  const [tab, setTab] = useState<Tab>(accountLoaded ? "more" : "yours");
  const [tabFor, setTabFor] = useState<boolean | null>(null);
  const { search, clearSearch } = useSearch(keptSearch?.words ?? "");
  const [filters, setFilters] = useState<Filters>(keptSearch?.filters ?? {});
  const [stats, setStats] = useState<Stats | null>(null);
  const [restores, setRestores] = useState(0); // increments to tell react to rebuild profile page

  const pendingWork = useRef<PendingWork>(null);
  const uploadRun = useRef(0); // current upload number so an old, slow upload cannot overwrite a newer one
  const profileSaves = useRef(0); // same as above but this isn't for resume, its for saving profile -> confirmedProfile

  const token = session?.access_token ?? null;
  const userId = session?.user.id ?? null;
  const signedIn = !!session;
  const ready = !!session && !!savedProfile?.profile;
  const readyToken = ready ? token : null; // signed in with a profile so give token for appending to server
  const hasProfile = !!session && (!!savedProfile?.profile || reviewing);
  const userMetadata = session?.user.user_metadata;
  const name = (userMetadata?.full_name as string | undefined) ?? (userMetadata?.name as string | undefined) ?? "";

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 3 · profile dropdown
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const [menuOpen, setMenuOpen] = useState(false);

  // when the avatar menu is open, a click outside closes it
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

  // if signedIn changes menaing the session meaning the user who signed in changes, then close the dropdown
  useEffect(() => setMenuOpen(false), [signedIn, view]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 4 · hero art (art section on top of every page)
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const climb = ready || !accountLoaded ? 0.78 : hasProfile ? 0.6 : 0.42; // how far up the climber walks, further once they have a profile
  const climbNow = useRef(climb);
  climbNow.current = climb;

  const hero = useRef<HTMLElement>(null);

  useEffect(() => followPointer(hero.current!), []);

  useEffect(() => playHero(hero.current!, view, climbNow, viewTo), [view]);

  // saving a profile moves the climber up
  useEffect(() => {
    if (view === "profile") placeClimber(hero.current!, climb, false);
  }, [climb, view]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 5 · session
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // loads on mount to keep user signed in
  useEffect(() => followSession(setSession, () => setAuthReady(true), setAccountError), []);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 6 · toasts
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const { toast, showToast, hideToast } = useToast(); // just popups

  // need to create an object then pass into tailor file as tailor is defined in there
  // i.e. instead of showToast("Signed out") -> tailor.toast("tailored")
  const tailor = useMemo(() => (readyToken ? { token: readyToken, toast: showToast } : null), [readyToken, showToast]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 7 · stats, preload, page title
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  useEffect(() => {
    request<Stats>("/stats").then(setStats, () => setStats(null)); // call stats API to set stats on mount  (shortlisted for you comes from profile)
  }, []);

  // before 4s: lazy load to ensure fast speed as not all code is downloaded
  // after 4s: preload pages to download code to be fast between clicks
  useEffect(() => {
    const timer = setTimeout(preloadPages, 4000);
    return () => clearTimeout(timer);
  }, []);

  // the browser tab's title on URL after #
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
  // 8 · jobs tab
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // with a profile they start on Yours, without one on More roles
  if (accountLoaded && tabFor !== ready) {
    setTabFor(ready);
    if (tabFor !== null || tab === "yours") setTab(ready ? "yours" : "more"); // boolean to the actual tab (tabFor changes when ready changes)
  }

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 9 · job lists
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // each tab's jobs are kept, so switching tabs shows them at once while they load again
  const listsKey = JSON.stringify([ready ? userId : null, filters, search.words]); // label for who's looking and filters
  const [lists, setLists] = useState<Partial<Record<Tab, JobList>>>({}); // saved jobs for every 1 of the 3 tabs
  const list = lists[tab] ?? unloadedList; // current tab job list
  // changes one tab's jobs, leaves the others alone
  const setList = useCallback((tabToChange: Tab, change: (old: JobList) => JobList) => {
    setLists((all) => {
      const old = all[tabToChange] ?? unloadedList;
      return { ...all, [tabToChange]: change(old) };
    });
  }, []);

  // all metadata states
  const [matchCounts, setMatchCounts] = useState<MatchCounts | null>(null);
  const [feedTotal, setFeedTotal] = useState<number | null>(null);
  const [visitorApplied, setVisitorApplied] = useState(() => readClicks().length);
  const loadRun = useRef(0);
  const listNow = { key: listsKey, userId, token: readyToken, tab, filters, words: search.words, list };
  const listContext = useRef(listNow);
  listContext.current = listNow;
  const saveQueues = useRef(new Map<string, Promise<string | null>>()); // each job's Apply and Move back requests, in order (jobId: promise)
  const movingJobs = useRef(new Set<string>()); // jobs whose card is mid-animation (jobId...)
  const movesMade = useRef(0); // whgenerv a jobs move this state increases so the old list isn't loaded, but rather its loaded again
  const tabScroll = useRef<Partial<Record<Tab, number>>>({}); // how far down each tab was scrolled down (tab: pixels down)

  // a new search, filter or user clears every tab's jobs and scroll position
  const [heldKey, setHeldKey] = useState(listsKey);
  if (heldKey !== listsKey) {
    // ensure UI and user state matches
    setHeldKey(listsKey);
    if (lists.more?.loaded && !lists.more.nextCursor) setFeedTotal(lists.more.items.length);
    setLists({});
    tabScroll.current = {};
  }

  // waits until every Apply and Move back is saved and no card is flying
  const movesSettled = useCallback(async () => {
    while (saveQueues.current.size || movingJobs.current.size) {
      await Promise.all(saveQueues.current.values());
      if (movingJobs.current.size) await wait(100);
    }
  }, []);

  // loads tabs for whichever tab you are on
  const loadList = useCallback(
    async (cursor: string | null): Promise<boolean> => {
      const { key, userId: who, token: auth, tab: t, filters: listFilters, words, list: shown } = listContext.current;
      const refresh = !cursor && shown.loaded; // reload an already loaded page with fresh data (cursor -> start from top + loaded means already shown)
      const run = ++loadRun.current;

      const replaced = () => loadRun.current !== run || listContext.current.key !== key;

      if (!refresh) setList(t, (was) => ({ ...was, loading: true, error: "" }));

      try {
        let page = null as ListPage | null;
        let moves = 0;

        // a reload keeps going until it has as many jobs as were showing
        const needsMore = (p: ListPage) => refresh && !!p.nextCursor && p.items.length < shown.items.length;

        while (!page || needsMore(page)) {
          // let any Apply or Move back finish first
          await movesSettled();
          if (replaced()) return true;

          // a job moved since the last page, so start again
          if (moves !== movesMade.current) page = null;
          moves = movesMade.current;

          // get the next jobs from the server
          const next = await readPage(t, auth && (await freshToken(who, auth)), words, listFilters, page ? page.nextCursor : cursor);
          if (replaced()) return true;

          // a job moved while we waited, so throw these away and try again
          const moved = moves !== movesMade.current || movingJobs.current.size > 0;
          page = moved ? null : joinPages(page, next);
        }

        const read = page;
        setList(t, (was) => {
          const { items, clickedAt, nextCursor } = joinPages(cursor ? was : null, read);
          return { items, clickedAt, nextCursor, loading: false, error: "", loaded: true };
        });

        // set states
        if (!auth) setVisitorApplied(readClicks().length);
        if (read.counts) setMatchCounts(read.counts);
        if (read.total !== undefined) {
          const applied = readClicks().filter(({ job }) => matchesSearch(job, words) && passesFilters(job, listFilters)).length;
          setFeedTotal(Math.max(0, read.total - applied));
        }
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

  // loads the jobs when they open Jobs or change tab, search or filters
  useEffect(() => {
    if (!accountLoaded || !onJobs) return;
    if (!listContext.current.list.loaded) {
      void loadList(null);
      return;
    }
    const timer = setTimeout(() => void loadList(null), 300);
    return () => clearTimeout(timer);
  }, [accountLoaded, onJobs, listsKey, tab, loadList]);

  // each tab goes back to where they'd scrolled to
  const changeTab = useCallback((next: Tab) => {
    const tabsTop = window.scrollY + (document.querySelector(".tabs")?.getBoundingClientRect().top ?? 0);
    const from = window.scrollY;
    tabScroll.current[listContext.current.tab] = from;
    flushSync(() => setTab(next));
    const to = tabScroll.current[next];
    if (to !== undefined && Math.max(from, to) > tabsTop) window.scrollTo(0, to);
  }, []);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 10 · matches loading
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // after they save a profile, a banner says their matches are being found and these states inform that banner
  const [matchesLoadingFor, setMatchesLoadingFor] = useState<string | null>(null);
  const [matchesLoadingAsk, setMatchesLoadingAsk] = useState(0); // goes up to ask the server again now
  const matchesLoading = !!readyToken && matchesLoadingFor === userId;
  const wereMatchesLoading = useRef(matchesLoading);
  wereMatchesLoading.current = matchesLoading;

  // asks the server every 3 seconds until their matches are ready
  useEffect(() => {
    if (!accountLoaded || !countShown || !readyToken) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // when ready show the new matches, hide the banner, then confetti
    const showMatches = async () => {
      const shown = listContext.current.tab;
      setLists((all) => ({ [shown]: all[shown] })); // the other tabs' jobs are out of date
      const loaded = await loadList(null);
      if (listContext.current.tab !== shown) setLists((all) => ({ ...all, [shown]: undefined }));
      if (stopped) return;
      if (!loaded) {
        timer = setTimeout(() => void ask(), 3000);
        return;
      }
      setMatchesLoadingFor(null);
      const saved = await request<SavedProfile>("/profile", readyToken).catch(() => null);
      if (!saved) return;
      setSavedProfile((s) => s && { ...s, matches: saved.matches });
      if (saved.matches > 0) void import("./pages/auth/helpers/celebrate").then((m) => m.celebrate());
    };

    const ask = async () => {
      const answer = await request<{ loading: boolean }>("/jobs/loading", readyToken).catch(() => null);
      if (stopped) return;
      const wasLoading = wereMatchesLoading.current;
      const loading = answer ? answer.loading : wasLoading; // no answer: assume nothing changed
      if (loading) setMatchesLoadingFor(userId);
      if (loading || !answer) timer = setTimeout(() => void ask(), 3000);
      else if (wasLoading) await showMatches();
    };

    void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [accountLoaded, onJobs, countShown, readyToken, userId, matchesLoadingAsk, loadList]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 11 · apply AND move back after applying (optimsitic frontend)
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // the number on each tab
  const tabCounts = useMemo<MatchCounts | null>(() => {
    if (ready) return matchCounts; // has a profile, stop here and send matcehs

    const passes = (job: Job) => passesFilters(job, filters) && matchesSearch(job, search.words);
    const applied = visitorApplied && readClicks().filter(({ job }) => passes(job)).length;
    let more = 0;

    if (lists.more?.loaded && !lists.more.nextCursor) more = lists.more.items.length;
    else if (feedTotal !== null) more = feedTotal;
    return { yours: 0, more, applied };
  }, [ready, filters, search.words, matchCounts, feedTotal, visitorApplied, lists.more]);

  // Try again on a list that didn't load (retry button when server messes up etc.)
  const retry = useCallback(() => {
    void loadList(list.items.length ? list.nextCursor : null);
    setMatchesLoadingAsk((n) => n + 1);
  }, [list, loadList]);

  // moves a job from one tab to another on screen, with the counts
  const moveJob = useCallback(
    (job: Job, from: Tab, to: Tab, appliedAt?: string) => {
      const { token: auth, words, filters: on } = listContext.current;
      const passes = matchesSearch(job, words) && passesFilters(job, on);
      movesMade.current++;

      setList(from, (l) => ({ ...l, items: l.items.filter((item) => item.jobId !== job.jobId) })); // remove that one job
      if (passes) setList(to, (l) => withJob(l, to, job, appliedAt)); // add job to other list

      // not signed in users, update counts
      if (!auth) {
        const change = to === "applied" ? 1 : from === "applied" ? -1 : 0;
        setVisitorApplied((n) => Math.max(0, n + change));
        if (passes) setFeedTotal((n) => (n === null ? n : Math.max(0, n - change)));
        return;
      }

      // same thing for normal users
      const change = to === "yours" ? 1 : from === "yours" ? -1 : 0;
      setSavedProfile((s) => s && { ...s, matches: Math.max(0, s.matches + change) });
      if (passes) setMatchCounts((c) => c && { ...c, [from]: Math.max(0, c[from] - 1), [to]: c[to] + 1 });
    },
    [setList],
  );

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 12 · apply AND move back after applying (backend)
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // {
  // "job-abc" → 1,   // Applied once
  // "job-xyz" → 3,   // Applied, moved back, Applied again
  // }
  const moveVersions = useRef(new Map<string, number>());

  // saves an Apply or Move back behind the scenes, one at a time per job and gives back the error
  const saveApplied = useCallback(
    async (job: Job, applied: boolean): Promise<string | null> => {
      movesMade.current++;
      if (!readyToken) {
        return saveClick(job, applied, userId) ? null : "Your browser didn’t let us save this job to Applied.";
      }

      return inOrder(saveQueues.current, job.jobId, async () => {
        const auth = await freshToken(userId, readyToken);
        await request(`/jobs/${encodeURIComponent(job.jobId)}/applied`, auth, applied ? "POST" : "DELETE");
      });
    },
    [userId, readyToken],
  );

  useEffect(() => {
    const clicks = readyToken ? readClicks().reverse() : [];
    if (!clicks.length) return;
    const moves = clicks.map(({ job }) => saveApplied(job, true).then((error) => error ?? saveClick(job, false)));
    void Promise.all(moves).then(() => loadList(null));
  }, [readyToken, saveApplied, loadList]);

  // when saving fails, the job goes back to the tab it came from and a toast says why (due to optimistic UI)
  const rollBack = useCallback(
    async (job: Job, version: number, error: string, went: Tab, back: Tab, appliedAt?: string) => {
      if (moveVersions.current.get(job.jobId) !== version) return;
      showToast(error);
      const shown = cardOf(job.jobId);
      if (shown) {
        movingJobs.current.add(job.jobId); // so we can't click on the jobs mid-flight to avoid being flown
        await flyCard(shown, "to", back);
        movingJobs.current.delete(job.jobId);
      }
      closeUp(() => moveJob(job, went, back, appliedAt)); // moveJob -> withJob -> at (closeup is animtion)

      const returned = shown ? null : cardOf(job.jobId);
      if (returned) await flyCard(returned, "from", went); // it runs when the user is in the feed that hte card is going back to which makes returend be that returned card and thus flies to that feed, what if user was on anopther feed,
    },
    [moveJob, showToast],
  );

  // Click Apply and the card flies to the Applied tab
  const moveToApplied = useCallback(
    async (job: Job) => {
      const from: Tab = isMatch(job) ? "yours" : "more";
      const version = nextVersion(moveVersions.current, job.jobId); // increase v
      const appliedAt = new Date().toISOString();

      // start saving, but don't wait for it yet
      movingJobs.current.add(job.jobId);
      const saving = saveApplied(job, true);

      // the job opened in a new browser tab, so wait until they're back to see the card fly
      await wait(150);
      if (await whenShown()) await wait(350);
      const card = cardOf(job.jobId);
      if (card) await flyCard(card, "to", "applied");
      movingJobs.current.delete(job.jobId);

      // move the job on screen (fly JOB FIRST then take it off the screen with move job) -> OPTIMSITC
      closeUp(() => moveJob(job, from, "applied", appliedAt));
      bumpCount("applied");
      showToast(`${openedText(job)}. Saved to Applied.`);

      // the save failed, so put it back
      const error = await saving;
      if (error) await rollBack(job, version, error, "applied", from);
    },
    [saveApplied, moveJob, showToast, rollBack],
  );

  // wrapper function for validation
  const applyToJob = useCallback(
    (job: Job) => {
      if (tab === "applied") {
        showToast(`${openedText(job)} again.`); // only one toast shown
        return;
      }
      if (movingJobs.current.has(job.jobId)) return;
      void moveToApplied(job);
    },
    [tab, moveToApplied, showToast],
  );

  // Move back SO the card slides out of Applied -> Yours if it has a score OR More roles if it doesn't
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());

  const moveBack = useCallback(
    async (job: Job, appliedAt: string | null) => {
      if (movingJobs.current.has(job.jobId)) return;

      const to: Tab = isMatch(job) ? "yours" : "more"; // has a score: Yours, if not: More roles
      const version = nextVersion(moveVersions.current, job.jobId);

      // start saving, but don't wait for it -> OPTIMSTIC
      movingJobs.current.add(job.jobId);
      const saving = saveApplied(job, false);

      // slide the card out
      setLeaving((s) => new Set(s).add(job.jobId));
      await wait(200); // leaving animation plays
      setLeaving((s) => new Set([...s].filter((id) => id !== job.jobId))); // so it doesn't play again
      movingJobs.current.delete(job.jobId);

      // move the job on screen (more after playing animation)
      closeUp(() => moveJob(job, "applied", to));
      showToast("Moved back to your jobs.");

      // backend failed so rollback
      const error = await saving;
      if (error) await rollBack(job, version, error, to, "applied", appliedAt ?? new Date().toISOString());
    },
    [saveApplied, moveJob, showToast, rollBack],
  );

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 13 · account: load, sign out, refresh
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // signing out clears everything that was theirs
  const resetSignedOut = useCallback(() => {
    uploadRun.current++;
    profileSaves.current++;
    tailoredJobs.clear();
    forgetSeenJobs();
    setModal((current) => (current?.kind === "parsing" ? null : current));
    setSavedProfile(null);
    setMatchCounts(null);
    setResume(null);
    setReviewing(false);
    setDraftState(EMPTY_PROFILE);
    clearSearch();
    setFilters({});
  }, [clearSearch]);

  // once signed in WE load their profile OR the resume they still have to review (edge cases)
  const accountLoadedFor = useRef<string | null>(null); // userId or null
  const wasSignedIn = useRef(hasStoredSession());

  // runs when someone signs-in or signs-out
  // signed-out: clear their stuff
  // refresh login token: makes effect run every hr
  // signed-in: load thier account
  useEffect(() => {
    if (!authReady) return; // wait for auth (if no auth, effect likely ran on mount when login wasn't checked)

    if (!userId || !token) {
      if (accountLoadedFor.current) resetSignedOut(); // sign-out case
      accountLoadedFor.current = null;
      setAccountError("");
      setAccountLoaded(true);
      if (wasSignedIn.current) showToast("You’ve been signed out. Log in to see your matches.");
      wasSignedIn.current = false;
      return;
    }

    // else, it has to be sign-in case
    wasSignedIn.current = true;
    if (accountLoadedFor.current === userId) return; // same person loaded so all good

    // someone else is loaded, so stop and reset
    if (accountLoadedFor.current) resetSignedOut();
    accountLoadedFor.current = null;
    saveClicks(readClicks().filter((click) => !click.by || click.by === userId));
    let cancelled = false;
    setAccountLoaded(false);
    setAccountError("");

    // fill in current fe state with saved profile
    void (async () => {
      try {
        const [loadedProfile, latestResume] = await Promise.all([request<SavedProfile>("/profile", token), fetchLatestResume(token)]);

        if (cancelled) return; // cleanup runs and the void function doesn't have to finbish executing as react will execute the cleap

        accountLoadedFor.current = userId;
        setSavedProfile(loadedProfile);
        setResume(latestResume);

        const kept = keptDraft(userId);
        const fromResume = latestResume?.status === "ready" ? latestResume.profile : null;

        // LOADING PROFILE

        // saved profile
        if (loadedProfile.profile) {
          const fromProfile = draftFromProfile(loadedProfile.profile); // cleanup the backend resposne
          setDraftState(kept?.draft ?? fromProfile);
          setReviewing(!!kept?.reviewing);
          // profile not saved but resume read
        } else if (fromResume) {
          setDraftState(kept?.reviewing ? kept.draft : draftFromResume(fromResume));
          setReviewing(true);
          // no saved or resume (hand-write) - only save profile row (below, no resume row)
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

  // keeps unsaved profile changes through a refresh
  useEffect(() => {
    if (!accountLoaded || accountLoadedFor.current !== userId) return;
    const unsaved = reviewing || draftChanged(draft, savedDraft);
    keepDraft(unsaved ? { userId, draft, reviewing } : null);
  }, [accountLoaded, userId, draft, savedDraft, reviewing]);

  // shows the newest saved profile, without touching anything they're part way through typing
  const pageNow = useRef({ savedProfile, draft, savedDraft, reviewing }); // setting up types then shoving data in
  pageNow.current = { savedProfile, draft, savedDraft, reviewing };

  const takeProfile = useCallback((saved: SavedProfile) => {
    const page = pageNow.current;
    setSavedProfile(saved); // server profile
    if (!saved.profile) return;
    const fromProfile = draftFromProfile(saved.profile);

    // pageNow.current = whats on page atm
    // saved.profile = what server saved

    // THIS IS NOT OPTIMSITIC
    // page.draft        the form, what they see and type in
    // page.savedDraft   what the server had last time this page asked
    // fromProfile       what the server has now
    const canUpdateForm = draftChanged(fromProfile, page.savedDraft) && !draftChanged(page.draft, page.savedDraft);
    if (!page.reviewing && (!page.savedProfile?.profile || canUpdateForm)) setDraftState(fromProfile);
  }, []);

  // asks backend for profile and wraps above function in a condiitonal call
  // ignores the answer if they saved, applied to a job or switched user while it waited
  const refreshProfile = useCallback(async () => {
    if (!accountLoadedFor.current) return;
    const { data, error } = await (await loadSupabase()).auth.getSession();
    if (error) throw error;
    if (!data.session) {
      setSession(null);
      return;
    }
    await movesSettled();
    const saves = profileSaves.current;
    const moves = movesMade.current;
    const saved = await request<SavedProfile>("/profile", data.session.access_token);
    const sameUser = accountLoadedFor.current === data.session.user.id;

    // this is for changing a profile in another device

    // when we gavenjt saved anymore ties and also havent applied for anymore jobs,
    // get the latest server profile and make frontend states reflect that saved profile
    if (sameUser && profileSaves.current === saves && movesMade.current === moves) takeProfile(saved);
  }, [takeProfile, movesSettled]);

  // coming back to the browser tab refreshes their profile; after half an hour away, the jobs too
  useEffect(() => {
    const refreshAll = async () => {
      await refreshProfile();
      if (viewTo.current === "jobs" && !(await loadList(null))) throw new Error("The list wasn't refreshed.");
    };
    return watchAway(refreshAll, () => void refreshProfile().catch(() => undefined));
  }, [loadList, refreshProfile]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 14 · modal open, close
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // opens a modal, or swaps the one that's open (shared between 2 modals as only one can be open at 1 time)
  const openModal = useCallback((next: Modal) => {
    setModalClosing(false); // stop the modal fade out
    setModal(next); // replaces previous modal (closeModal can close current modal by setting it null)
  }, []);

  // fades the modal out and sets it to null
  const closeModal = useCallback(async (after?: () => void) => {
    // after could be for showing toast etc.
    uploadRun.current++;
    setModalClosing(true);
    await wait(180);

    setModal(null);

    setModalClosing(false);
    if (after) after();
    else pendingWork.current = null;
  }, []);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 15 · resume upload
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // uploads the resume and waits while it's read then opens it to review
  // no file means one is already being read AND NO IT DOESN'T MEAN THEY HAVEN'T UPLOADED RESUME YET because this function would never have been called
  const startUpload = useCallback(
    async (file: File | null, accessToken: string) => {
      const run = ++uploadRun.current;
      const replaced = () => run !== uploadRun.current; // neweer resume replaced old one

      openModal({ kind: "parsing" });

      try {
        if (file) await uploadResume(file, accessToken);
        const read = await waitForResume(accessToken, replaced);
        if (!read) return;

        const parsed = read.status === "failed" ? null : read.profile;
        if (!parsed) {
          void closeModal(() => showToast("We couldn’t read that resume. Try another file."));
          return;
        }

        const review = () => {
          setResume(read); // gemini parsing of resume
          setDraftState(draftFromResume(parsed)); // set the draft which is the resume + user changes
          setReviewing(true); // set reviewing true for modal of "find my matches" to pop up
        };

        void closeModal(() => go("profile", review));
      } catch (err) {
        if (!replaced()) void closeModal(() => showToast(errorMessage(err)));
      }
    },
    [openModal, closeModal, showToast, go],
  );

  // uploading resume WRAPPING ABOVE
  const onFile = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]; // only 1 file
      event.target.value = "";

      if (!file || modal?.kind === "parsing") return;

      const problem = fileProblem(file);
      if (problem) {
        showToast(problem);
        return;
      }

      // if not signed in, get that modal up
      const current = await currentSession().catch(() => session);
      if (!current) {
        pendingWork.current = { kind: "file", file };
        openModal({ kind: "signin" });
        return;
      }

      void startUpload(file, current.access_token);
    },
    [modal?.kind, session, showToast, openModal, startUpload],
  );

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 16 · save profile
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  const [saving, setSaving] = useState(false);

  // saves the profile and opens Yours AND if saving fails, they stay on the profile with their changes
  //
  // called for resume & hand-written setups BUT resume just has an extra setup
  const submitProfile = useCallback(
    async (kind: "create" | "save", accessToken: string | null = token, toSave: ConfirmedProfile = draft) => {
      const problem = draftProblem(toSave);

      if (problem) {
        // save by hand
        if (kind === "create") {
          setFormError(problem);
          if (!toSave.wanted_roles.length) document.getElementById("b-role")?.focus();
        } else showToast(problem); // save by resume
        return;
      }

      // sign in before saving
      if (!accessToken) {
        pendingWork.current = { kind: "basics", draft: toSave };
        openModal({ kind: "signin" });
        return;
      }

      if (saving) return; // if another request is being saved, stop this

      setSaving(true);
      hideToast(); // hide toast if there was one from a previous error

      const body = profileFromDraft(toSave);
      const confirmed = draftFromProfile(body); // just clean up what the FE wants to save so we can save clean version in backend as server requires a certain format
      const run = ++profileSaves.current;
      let saved = false;

      try {
        const auth = await freshToken(userId, accessToken);
        const latest = kind === "create" ? await request<SavedProfile>("/profile", auth) : null; // get latest profile

        if (run !== profileSaves.current) return; // this is old version as profile has already been overwritten by another

        // create a profile BUT somehow the user already has ane xisting one, therefore they shoudl edit not create
        if (latest?.profile) {
          takeProfile(latest);
          showToast("You already have a profile, so we’ve opened it.");
          return;
        }
        await request("/profile/confirm", auth, "POST", body); // append new profile
        saved = true;
      } catch (err) {
        if (run !== profileSaves.current) return; // a newer save is on its way
        go("profile"); // stay in profile page SO WE CAN BRING THEM BACK IF THEY CLICKED ELSEWHERE
        showToast(err instanceof Error && !(Number(err.cause) >= 500) ? err.message : "We couldn’t save your profile. Please try again.");
        return;
      } finally {
        if (!saved || run !== profileSaves.current) setSaving(false);
      }

      if (run !== profileSaves.current) return;
      profileSaves.current++;

      // successful AND past early returns so go to jobs feed
      go("jobs", () => {
        setSaving(false);
        setSavedProfile((s) => ({ profile: body, matches: s?.matches ?? 0 }));
        setDraftState((d) => (draftChanged(d, toSave) ? d : confirmed));
        setReviewing(false);
        setMatchesLoadingFor(userId);
        setMatchesLoadingAsk((n) => n + 1);
        setTab("yours");
        clearSearch();
        setFilters({});
      });
      void loadList(null);
    },
    [token, userId, draft, saving, openModal, go, loadList, showToast, hideToast, takeProfile, clearSearch],
  );

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 17 · sign in with Google
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // EDGE CASE incoming: this effect runs in the forgotten session page to close the modal
  // Tab 1: picks a resume → "Sign in to continue" pop-up
  // gets distracted, leaves it there
  // Tab 2: opens ApplyAhead again from LinkedIn, logs in there
  // Back to tab 1: the pop-up's still asking them to sign in, but they already are
  useEffect(() => {
    if (!session || modal?.kind !== "signin" || modal.busy) return; // !session AS thats not the edge case they are targeting

    if (!accountLoaded || accountLoadedFor.current !== session.user.id) return; // mismatch so wait until person's account has finished loading

    void takeSignInReturn(); // delete the sign-in user info and resume stored AS this effect runs after all successful

    // use pendingWork heap instead of browser storage
    const work = pendingWork.current;
    pendingWork.current = null; // set to null as mistaken file should be reuploded instead of retried

    if (work?.kind === "file") {
      // opens modal to show parsing animation regardless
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
  }, [session, modal, accountLoaded]);

  const [loggingIn, setLoggingIn] = useState(false);

  // changes the sign-in modal's button or error, if it's open
  const updateSignIn = useCallback(
    (patch: { busy?: boolean; error?: string }) => setModal((d) => (d?.kind === "signin" ? { ...d, ...patch } : d)),
    [],
  );

  // normal case where they return from google and we should pick off the previously uploaded resume to parse it
  const returnChecked = useRef(false);

  useEffect(() => {
    if (!accountLoaded || returnChecked.current) return; // don't run if google account isn't loaded

    returnChecked.current = true; // so we don't check again OR display the same errors from prev checks

    const problem = callbackProblem(signInCallback, !!session);
    clearCallbackAddress(); // clear URL

    void (async () => {
      const signInReturn = await takeSignInReturn(); // gets user data WITH resume etc. then deletes it from storage

      if (!signInReturn) {
        if (problem) showToast(problem);
        if (session && resume?.status === "parsing") void startUpload(null, session.access_token); // continue upload after sign-in
        return;
      }

      // branch into resume and bascis
      let work: PendingWork = null;
      let basics: ConfirmedProfile | null = null;
      if (signInReturn.kind === "file" && signInReturn.file) {
        work = { kind: "file", file: signInReturn.file };
      } else if (signInReturn.kind === "basics" && !savedProfile?.profile) {
        work = signInReturn;
        basics = signInReturn.draft;
      }

      // put back what u typed in that form
      const putBack = () => {
        if (!basics) return;
        setDraftState(basics);
        setRestores((n) => n + 1);
      };

      // just press login SO ALL THEY DO IS CLICK UPLOAD
      if (session && signInReturn.kind === "login" && !savedProfile?.profile && !resume) {
        go("profile");
        nudgeUpload();
        return;
      }

      const settled = !!session && !work;
      if (settled && signInReturn.kind === "file")
        showToast("Signed in. Choose your resume again to upload it."); // resume couldn't be saved
      else if (settled) showToast(`Signed in as ${session.user.email}.`); // successfully signed in adn uploaded

      const onProfilePage = !!savedProfile?.profile || !!resume?.profile;
      // if profile loaded GO TO PROFILE PAGE TO CONFIRM OR JUST BACK TO THE PAGE U WERE ON (since they were yanked to profile by google signin)
      go(settled && !savedProfile?.profile ? "profile" : view, basics || !onProfilePage ? putBack : undefined);

      // sign-in first
      if (!session) {
        if (signInReturn.kind === "login" && !problem) return;
        pendingWork.current = work;
        openModal({ kind: "signin", error: problem ?? "", fromLogin: signInReturn.kind === "login" });
        return;
      }

      // easy branches
      if (work?.kind === "file") void startUpload(work.file, session.access_token);
      else if (work?.kind === "basics") void submitProfile("create", session.access_token, work.draft);
      else if (resume?.status === "parsing") void startUpload(null, session.access_token);
    })();
  }, [accountLoaded]);

  // when they click continue with google but then back arrow as they change mind
  useEffect(
    () =>
      listen<PageTransitionEvent>(window, "pageshow", (event) => {
        if (!event.persisted) return;
        void takeSignInReturn();
        updateSignIn({ busy: false });
        setLoggingIn(false);
      }),
    [updateSignIn],
  );

  // Continue with Google BUT save first
  const continueWithGoogle = async () => {
    updateSignIn({ busy: true, error: "" });
    await saveSignInReturn(pendingWork.current, search.words, filters);
    try {
      await goToGoogle();
    } catch {
      void takeSignInReturn(); // delete shit if sign-in messed up
      const error = "We couldn’t sign you in. Refresh the page and try again.";
      if (modal) updateSignIn({ busy: false, error });
      else showToast(error);
      setLoggingIn(false);
    }
  };

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 18 · infinite scroll
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // server's still finding your matches & user is on your's tab FOR finding matches banner and loading look
  const matchingHere = matchesLoading && tab === "yours";

  // see if next cursor exists and that list is not nearly done (server sets nextCursor)
  const canLoadMore = !!list.nextCursor && !list.loading && !list.error && !matchingHere;

  const sentinel = useRef<HTMLDivElement>(null); // invisable div lower than the last job on feed

  useEffect(() => {
    if (!sentinel.current || !canLoadMore) return; // if we aren't at the last job or cant load more, stop

    return whenNear(sentinel.current, () => void loadList(list.nextCursor)); // triggers loadList when we near bottom
  }, [canLoadMore, view, list.nextCursor, loadList]);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 19 · seen jobs tracking
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // slice top 20 for retraining
  const topIds = list.items.slice(0, 20).map((item) => item.jobId); // just top 20 from their list

  // hands back function for deleting seen jobs
  const forgetSeenJobs = useSeenJobs(readyToken, onJobs && tab === "yours" && !matchingHere, topIds);

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 20 · profile save bar
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // typing in the profile changes the draft and clears the error IF THERE IS
  const setDraft = useCallback((patch: Partial<ConfirmedProfile>) => {
    setDraftState((d) => ({ ...d, ...patch }));
    setFormError(""); // dw its pressed in create
  }, []);

  // Function for retry button
  const retryAccount = () => (authReady && session ? setAccountAsk((n) => n + 1) : window.location.reload());

  // this is for the bar at the bottom of the profile, e.g. check a new resume, save changes (new resume vs later change)
  const reviewBar = view === "profile" && reviewing && !!session && !modal;
  const saveBar = view === "profile" && ready && !reviewing && draftChanged(draft, savedDraft) && !modal;

  // discard changes button
  const discard = () => {
    if (saving) return; // saving profile? don't discard

    setDraftState(savedDraft); // reset it back
    setReviewing(false);
    setFormError("");
  };

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // 21 · menu items
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  // what's in the avatar menu, signed in or not
  const menuItems = signedIn
    ? [
        { label: "Your profile", icon: ProfileIcon, run: () => go("profile") },
        {
          label: "Sign out",
          icon: SignOutIcon,
          run: async () => {
            wasSignedIn.current = false;
            const { auth } = await loadSupabase();
            const { error } = await Promise.race([auth.signOut(), wait(3000).then(() => ({ error: true }))]);
            if (error) void signOutHere();
            saveClicks(readClicks().filter((click) => click.by !== userId));
            resetSignedOut();
            setSession(null);
            void loadList(null);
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
            setLoggingIn(true);
            void continueWithGoogle();
          },
        },
        { label: "Create profile", icon: CreateProfileIcon, run: () => go("profile") },
      ];
  // the header and footer links and buttons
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
  // 22 · render
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════

  return (
    <>
      {/* ── header ────────────────────────────────────────────────────────────────────────────────────────────── */}
      <header className="hdr">
        <div className="top">
          <a {...linkTo("jobs")} className="brand" id="home" aria-label="ApplyAhead">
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
                      disabled={loggingIn && item.label === "Log in"}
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
          <Suspense
            fallback={
              <div className="card narrow" data-busy="true">
                <SkeletonRows />
              </div>
            }
          >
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
                items={matchingHere ? [] : list.items}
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
        <p>© {new Date().getFullYear()} ApplyAhead</p>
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
            <button type="button" className={`choose${saving ? " is-busy" : ""}`} onClick={() => void submitProfile("save")}>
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
              busy={!!modal.busy}
              error={modal.error ?? ""}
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

if (window.location.origin === import.meta.env.VITE_SITE_URL?.replace("https:", "http:"))
  window.location.replace(window.location.href.replace("http:", "https:"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
