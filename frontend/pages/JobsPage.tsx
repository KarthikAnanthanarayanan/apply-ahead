import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import type { EmploymentType, Job, Stats, WorkMode } from "../api/jobs";
import type { Match } from "../api/matches";
import { ArrowIcon, FilterIcon, SearchIcon, StarIcon } from "../components/Icons";
import { TypingHeadline } from "../features/jobs/TypingHeadline";
import { filterCount, WORK_MODES, NO_FILTERS, STATE_CODES, EMPLOYMENT_TYPES, type Filters } from "../features/jobs/filters";
import { headlineLines } from "../features/jobs/headline";
import { JobCard } from "../features/jobs/JobCard";
import { MatchingBanner, type MatchingRun } from "../features/jobs/MatchingBanner";
import type { TailorSession } from "../features/jobs/TailorDialog";
import { EMPLOYMENT_TYPE_LABELS, WORK_MODE_LABELS } from "../features/jobs/jobLabels";
import { prefersReducedMotion } from "../lib/reducedMotion";

export type Tab = "yours" | "more" | "clicked";
export const TABS: Tab[] = ["yours", "more", "clicked"];

const PHONE_MAX_PX = 420; // narrower than this, the search prompt is short so it never truncates
const INTERVIEW_RATE = 78;

interface Search {
  query: string; // what's in the box
  words: string; // what the lists were searched for: the box's text when Enter was last pressed
  setQuery: (q: string) => void;
  runNow: () => void;
  clear: () => void;
}

let statRuns = 0;

export function JobsPage(props: {
  ready: boolean; // a confirmed profile
  name: string;
  search: Search;
  filters: Filters;
  onFilters: (filters: Filters) => void;
  kinds: Stats | null;
  tab: Tab;
  onTab: (tab: Tab) => void;
  counts: Record<Tab, number> | null;
  items: (Job | Match)[];
  clickedAt: Record<string, string>;
  matching: boolean; // the profile's save is matching: the list waits for its rows
  run: MatchingRun; // the matching run, for the headline and the banner under it
  leaving: Set<string>;
  loading: boolean;
  error: string | null;
  retry: () => void;
  sentinel: RefObject<HTMLDivElement | null>;
  onApply: (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => void;
  tailor: TailorSession | null; // signed in with a confirmed profile: cards offer Tailor
  onMoveBack: (job: Job | Match) => void;
  goProfile: () => void;
  seeScore: () => void; // a visitor's "See score" on a row
  goHow: () => void;
}) {
  const { ready, name, search, tab, onTab, counts, items, clickedAt, matching, leaving, loading, error, sentinel, run } = props;
  const { filters, kinds, onFilters: setFilters } = props;
  const tabPanel = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(() => window.innerWidth < PHONE_MAX_PX);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const listening = new AbortController();
    window.addEventListener(
      "resize",
      () => {
        clearTimeout(timer);
        timer = setTimeout(() => setNarrow(window.innerWidth < PHONE_MAX_PX), 150);
      },
      { passive: true, signal: listening.signal },
    );
    return () => {
      clearTimeout(timer);
      listening.abort();
    };
  }, []);
  const prompt = narrow ? "Search roles" : ready && name.trim() ? "What’s your next move?" : "What’s your dream role?";

  // Once a filter has changed, a polite live region says how many jobs the tab now shows.
  const filterButton = useRef<HTMLButtonElement>(null);
  const [filtered, setFiltered] = useState(false);
  const shownCount = counts?.[tab] ?? items.length;
  const status = filtered && !loading ? `${shownCount} ${shownCount === 1 ? "job" : "jobs"} shown` : "";
  const filterBox = {
    filters,
    onFilters: (next: Filters) => {
      setFiltered(true);
      setFilters(next);
    },
    kinds,
    button: filterButton,
    status,
  };

  // Three equal tabs: the selected one sits on a white pill that only ever slides (a transform), never resizes. Each has
  // a blue count of its jobs for the search and filters.
  const pill = useRef<HTMLSpanElement>(null);
  const tabList = useRef<HTMLDivElement>(null);
  const pillWas = useRef<{ x: number; w: number } | null>(null);

  useLayoutEffect(() => placePill(pill.current, tabList.current, pillWas, true), [tab]);

  // The tabs change size when the fonts load or the window resizes: the pill follows them without sliding.
  useEffect(() => {
    const el = tabList.current;
    if (!el) return;
    const follow = new ResizeObserver(() => placePill(pill.current, el, pillWas, false));
    follow.observe(el);
    return () => follow.disconnect();
  }, []);

  const lines = headlineLines({ ready, matching: run.running, totalJobs: kinds?.jobs ?? null });
  // A change of state starts the headline again from its first line; a changed count waits for its line to come round.
  const lineState = !ready ? "visitor" : run.running ? "matching" : "ready";

  const waitingForRows = matching && tab !== "clicked"; // an empty list fills once the jobs are scored
  const showSkeleton = items.length === 0 && (waitingForRows || loading);
  return (
    <>
      {/* The headline card: a user's typed headline, the matching banner and the search; a visitor's pitch. */}
      {ready ? (
        <section className="narrow" aria-labelledby="jobs-h">
          <div className="card jobs-card">
            <TypingHeadline id="jobs-h" className="title" lines={lines} state={lineState} settle={!run.running} />
            <MatchingBanner run={run} yours={counts?.yours ?? null} />
            <SearchBox id="q-hero" search={search} prompt={prompt} box={filterBox} />
          </div>
        </section>
      ) : (
        <section className="narrow" aria-labelledby="up-h">
          <div className="card">
            <div className="welcome">
              <TypingHeadline id="up-h" className="title" lines={lines} state={lineState} settle />
              <p className="lede">
                <span className="lede-rest">
                  <u>Less saturated</u> jobs scored against your profile helped <StatPop /> of users land an interview.
                </span>
              </p>
              <div className="cta-row">
                <button type="button" className="choose" onClick={props.goProfile}>
                  Add your profile
                </button>
                <button type="button" className="ghost how-btn" onClick={props.goHow}>
                  <StarIcon />
                  Why you’re ahead
                </button>
              </div>
            </div>
          </div>
        </section>
      )}
      <section className={`feed${ready ? "" : " feed-v"}`}>
        {!ready && <SearchBox id="q-feed" search={search} prompt={prompt} box={filterBox} />}
        <div
          className="tabs"
          role="tablist"
          aria-label="Jobs"
          ref={tabList}
          onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
            const at = TABS.indexOf(tab);
            const to = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: TABS.length - 1 }[
              event.key
            ];
            if (to === undefined) return;
            event.preventDefault();
            const next = TABS[(to + TABS.length) % TABS.length]!;
            switchTab(next, tab, onTab, tabPanel);
            tabList.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
          }}
        >
          <span className="tab-ind" aria-hidden="true" ref={pill} />
          {TABS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              className="seg"
              data-tab={id}
              id={`tab-${id}`}
              aria-selected={tab === id}
              aria-controls="tab-panel"
              tabIndex={tab === id ? 0 : -1}
              onClick={(event) => {
                switchTab(id, tab, onTab, tabPanel);
                event.currentTarget.focus({ preventScroll: true });
              }}
            >
              {{ yours: "Yours", more: "More roles", clicked: "Applied" }[id]}
              {counts && counts[id] > 0 && (
                <span className="tab-n">
                  <span className="sr">, </span>
                  {/* 1,000 and up reads as "16.2k" */}
                  {counts[id] >= 1000 ? `${(counts[id] / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(counts[id])}
                  <span className="sr"> {counts[id] === 1 ? "job" : "jobs"}</span>
                </span>
              )}
            </button>
          ))}
        </div>
        <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} aria-busy={showSkeleton} className="list" ref={tabPanel}>
          <h2 className="sr">{{ yours: "Your jobs", more: "More roles", clicked: "Applied jobs" }[tab]}</h2>
          {/* Three placeholder rows in the shape of a job while the first page loads or the matches are prepared, so the
              list never looks empty. */}
          {showSkeleton && (
            <>
              {!waitingForRows && (
                <p className="sr" role="status">
                  Loading jobs
                </p>
              )}
              <div aria-hidden="true">
                {Array.from({ length: 3 }, (_, i) => (
                  <div key={i} className="skel">
                    <i className="sk-ring" />
                    <div className="sk-lines">
                      <i className="sk-a" />
                      <i className="sk-b" />
                      <i className="sk-c" />
                    </div>
                    <i className="sk-btn" />
                  </div>
                ))}
              </div>
            </>
          )}
          {!loading &&
            items.length === 0 &&
            !waitingForRows &&
            (error ? (
              <div className="notice">
                <h3>We couldn’t load these jobs</h3>
                <p role="alert">{error}</p>
                <button type="button" className="ghost" onClick={props.retry}>
                  Try again
                </button>
              </div>
            ) : tab === "yours" && !ready ? (
              <div className="notice">
                <h3>See which jobs are yours</h3>
                <p>
                  Add your profile and every job gets a match score, so the ones most likely to land you an{" "}
                  <u className="em-u">interview</u> rise to the top.
                </p>
                <button type="button" className="choose" onClick={props.goProfile}>
                  Add your profile
                </button>
              </div>
            ) : filterCount(filters) > 0 ? (
              <div className="notice">
                <h3>{search.words ? "Nothing matches that search with those filters" : "Nothing matches those filters"}</h3>
                <p>Try removing one, or clear them to see everything again.</p>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    filterBox.onFilters(NO_FILTERS);
                    filterButton.current?.focus({ preventScroll: true });
                  }}
                >
                  Clear filters
                </button>
              </div>
            ) : tab === "clicked" && !search.words ? (
              <div className="notice">
                <h3>Nothing applied to yet</h3>
                <p>Jobs you open with Apply land here, so you can keep track of where you’ve been.</p>
              </div>
            ) : search.words ? (
              <div className="notice">
                <h3>Nothing matches that search</h3>
                <button type="button" className="ghost" onClick={search.clear}>
                  Clear search
                </button>
              </div>
            ) : tab === "yours" ? (
              <div className="notice">
                <h3>No strong matches yet</h3>
                <p>Add roles or skills to your profile and we’ll score again.</p>
                <button type="button" className="choose" onClick={props.goProfile}>
                  Edit profile
                </button>
              </div>
            ) : (
              <div className="notice">
                <h3>Nothing here yet</h3>
                <p>{ready ? "Every job that fits you is already in Yours." : "No open roles right now. New ones land every night."}</p>
              </div>
            ))}
          {items.map((job) => (
            <JobCard
              key={job.jobId}
              job={job}
              appliedOn={
                // "4 Dec": the day it was marked applied, in Sydney time
                tab === "clicked" && clickedAt[job.jobId]
                  ? new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", timeZone: "Australia/Sydney" }).format(
                      new Date(clickedAt[job.jobId]!),
                    )
                  : null
              }
              leaving={leaving.has(job.jobId)}
              onApply={props.onApply}
              onMoveBack={props.onMoveBack}
              onAddProfile={props.seeScore}
              locked={!ready}
              tailor={props.tailor}
            />
          ))}
          {error && items.length > 0 && (
            <div className="list-end">
              <button type="button" className="ghost" onClick={props.retry}>
                Try again
              </button>
            </div>
          )}
          <div ref={sentinel} aria-hidden="true" />
        </div>
      </section>
    </>
  );
}

// Puts the pill under the selected tab, sliding there from where it was when slide is set.
function placePill(
  pill: HTMLSpanElement | null,
  tabList: HTMLDivElement | null,
  was: RefObject<{ x: number; w: number } | null>,
  slide: boolean,
) {
  const selected = tabList?.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!pill || !selected) return;
  const to = { x: selected.offsetLeft, w: selected.offsetWidth };
  const from = (slide && was.current) || to;
  pill.style.width = `${to.w}px`;
  pill.style.transition = "none";
  pill.style.transform = `translateX(${from.x}px)`;
  if (from.x !== to.x) {
    void pill.offsetWidth;
    pill.style.transition = "";
    pill.style.transform = `translateX(${to.x}px)`;
  }
  was.current = to;
}

function switchTab(next: Tab, tab: Tab, onTab: (tab: Tab) => void, panel: RefObject<HTMLDivElement | null>) {
  if (next === tab) return;
  const forward = TABS.indexOf(next) > TABS.indexOf(tab);
  onTab(next);
  if (prefersReducedMotion()) return;
  requestAnimationFrame(() =>
    panel.current?.animate(
      [
        { opacity: 0, transform: `translateX(${forward ? 12 : -12}px)` },
        { opacity: 1, transform: "none" },
      ],
      { duration: 320, easing: "cubic-bezier(.22,1,.36,1)" },
    ),
  );
}

// The search box, with the filter button inside it and the filter panel opening under it. Escape closes the panel and
// puts focus back on its button.
function SearchBox({
  id,
  search,
  prompt,
  box,
}: {
  id: string;
  search: Search;
  prompt: string;
  // The job filters, the button that opens them and what the live region last said about them.
  box: {
    filters: Filters;
    onFilters: (filters: Filters) => void;
    kinds: Stats | null; // the work modes and employment types some job has; null while unknown, which offers them all
    button: RefObject<HTMLButtonElement | null>;
    status: string;
  };
}) {
  const input = useRef<HTMLInputElement>(null);
  const [filterPanel, setFilterPanel] = useState<"closed" | "opening" | "open" | "closing">("closed");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const open = filterPanel === "opening" || filterPanel === "open";
  const { filters, onFilters, kinds } = box;
  const n = filterCount(filters);
  // Location always offers every state; work mode and job type only what some job has.
  const options: Record<keyof Filters, readonly string[]> = {
    where: STATE_CODES,
    mode: kinds ? WORK_MODES.filter((mode) => kinds.workModes.includes(mode)) : WORK_MODES,
    type: kinds ? EMPLOYMENT_TYPES.filter((type) => kinds.employmentTypes.includes(type)) : EMPLOYMENT_TYPES,
  };
  return (
    <div
      className="sf"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.preventDefault();
        setPanelOpen(false, timer, setFilterPanel);
        box.button.current?.focus();
      }}
    >
      <div className="search" role="search">
        <SearchIcon />
        <label htmlFor={id} className="sr">
          {prompt} Search by role or company
        </label>
        <input
          ref={input}
          id={id}
          type="search"
          placeholder={prompt}
          value={search.query}
          onChange={(e) => search.setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            search.runNow();
          }}
        />
        {/* The quiet filter button: brand blue with a count while any filter is on. */}
        <button
          ref={box.button}
          type="button"
          className="ibtn fbtn"
          data-on={n > 0}
          aria-expanded={open}
          aria-controls="filters"
          aria-label={`Filters${n ? `, ${n} on` : ""}`}
          onClick={() => setPanelOpen(!open, timer, setFilterPanel)}
        >
          <FilterIcon />
          {n > 0 && (
            <span className="fbtn-n" aria-hidden="true">
              {n}
            </span>
          )}
        </button>
        <button
          type="button"
          className="ask"
          aria-label="Search"
          onClick={() => {
            search.runNow();
            input.current?.focus();
          }}
        >
          <ArrowIcon />
        </button>
      </div>
      <div
        id="filters"
        className={`filters${filterPanel === "opening" ? " opening" : filterPanel === "closing" ? " closing" : ""}`}
        role="group"
        aria-label="Filter jobs"
        hidden={filterPanel === "closed"}
      >
        {(Object.keys(options) as (keyof Filters)[])
          .filter((group) => options[group].length > 0)
          .map((group) => (
            <div key={group} className="fgroup">
              <span className="flabel" id={`fl-${group}`}>
                {{ where: "Location", mode: "Work mode", type: "Job type" }[group]}
              </span>
              <div className="fchips" role="group" aria-labelledby={`fl-${group}`}>
                {options[group].map((value) => (
                  <button
                    key={value}
                    type="button"
                    className="fchip"
                    aria-pressed={(filters[group] as string[]).includes(value)}
                    onClick={() => {
                      const values = filters[group] as string[];
                      onFilters({ ...filters, [group]: values.includes(value) ? values.filter((v) => v !== value) : [...values, value] });
                    }}
                  >
                    {group === "mode"
                      ? WORK_MODE_LABELS[value as WorkMode]
                      : group === "type"
                        ? EMPLOYMENT_TYPE_LABELS[value as EmploymentType]
                        : value}
                  </button>
                ))}
              </div>
            </div>
          ))}
        {n > 0 && (
          <div className="ffoot">
            <button
              type="button"
              className="textbtn"
              onClick={() => {
                onFilters(NO_FILTERS);
                box.button.current?.focus({ preventScroll: true });
              }}
            >
              Clear filters
            </button>
          </div>
        )}
        <span className="sr" role="status">
          {box.status}
        </span>
      </div>
    </div>
  );
}

function setPanelOpen(
  next: boolean,
  timer: RefObject<ReturnType<typeof setTimeout> | undefined>,
  setPanel: (panel: "closed" | "opening" | "open" | "closing") => void,
) {
  clearTimeout(timer.current);
  if (prefersReducedMotion()) return setPanel(next ? "open" : "closed");
  setPanel(next ? "opening" : "closing");
  // Opening waits for the panel's fade in (app.css, 240ms) to finish; closing, for its "closing" animation.
  timer.current = setTimeout(() => setPanel(next ? "open" : "closed"), next ? 300 : 160);
}

// The one number in the pitch counts up from 0 each time the Jobs page opens, once it's on screen (and, the first
// time, once the intro has finished), then lands with a small pop.
function StatPop() {
  const el = useRef<HTMLElement>(null);
  const [shown, setShown] = useState(INTERVIEW_RATE);
  useEffect(() => {
    if (prefersReducedMotion()) return;
    // On the first visit it waits for the intro to finish, so it isn't missed.
    const wait = performance.now() + (statRuns++ === 0 ? 2400 : 600);
    const count = { start: 0, raf: 0 };
    count.raf = requestAnimationFrame((now) => statFrame(now, wait, el, setShown, count));
    return () => cancelAnimationFrame(count.raf);
  }, []);
  return (
    <strong ref={el} className="stat-pop">
      {shown}%
    </strong>
  );
}

function statFrame(
  now: number,
  wait: number,
  el: RefObject<HTMLElement | null>,
  setShown: (n: number) => void,
  count: { start: number; raf: number },
) {
  const node = el.current;
  if (!node) return;
  if (!count.start) {
    const box = node.getBoundingClientRect();
    if (now < wait || document.hidden || box.bottom < 0 || box.top > window.innerHeight) {
      count.raf = requestAnimationFrame((t) => statFrame(t, wait, el, setShown, count));
      return;
    }
    count.start = now;
  }
  const k = Math.min(1, (now - count.start) / 1700);
  setShown(Math.round(INTERVIEW_RATE * (1 - Math.pow(1 - k, 3))));
  if (k < 1) count.raf = requestAnimationFrame((t) => statFrame(t, wait, el, setShown, count));
  else
    node.animate([{ transform: "scale(1)" }, { transform: "scale(1.2)" }, { transform: "scale(1)" }], {
      duration: 560,
      easing: "cubic-bezier(.22,1,.36,1)",
    });
}
