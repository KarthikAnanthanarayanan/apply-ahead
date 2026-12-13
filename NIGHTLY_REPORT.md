# Nightly cleanup report — branch `nightly-cleanup`

Branched from `cleanup` at f8f1272. 15 commits plus this report, each checked (typecheck, prettier, server + frontend tests, build) and pushed to
`origin/nightly-cleanup`. Nothing pushed to main, no force pushes, no new dependencies. **Local database only**: the live database was
not touched.

## Loops

6 loops. Loops 1–5 each cut something. Loop 6 cut nothing:
- `tsc --noUnusedLocals --noUnusedParameters` is clean on server and frontend.
- No export is unused.
- Every data check is unchanged.

Loops 2–5 each ended with an independent read-only audit. Their findings got smaller every round: about 18 lines of checks, then about 55
lines, then 12 small items, then 4, then 1.

## Before → after

| | Before | After |
|---|---|---|
| TS files | 197 | 197 |
| TS lines | 24,396 | 24,300 |
| Tracked files | 356 | 357 (+ migration 0126) |
| CSS lines | 756 | 754 |
| Diff vs f8f1272 | | 38 files, +189 / −271 |
| Server tests | 916 pass / 0 fail | 916 pass / 0 fail |
| Frontend tests | 77 pass | 77 pass |
| Typecheck / build | OK | OK |
| Lint (prettier --check) | **failed** (signInReturn.ts), fixed first in b18fe22 | OK |
| DB tables / columns / indexes / functions | 9 / 55 / 22 / 21 | 9 / 55 / 22 / 21 |
| DB public size | 302 MB (jobs 289 MB) | 302 MB (jobs 289 MB) |

The test count didn't change: no tests were removed, and one duplicate assertion was dropped. Every index has scans and every column is
used, so the DB had nothing to drop this run; the logo and raw_data cuts happened in the earlier `cleanup` run.

Matching was measured after every matching change. All three local profiles have identical top-20s vs the nightly baseline (100%
overlap). Senior-ish jobs in each top 20: senior profile 20, graduate profile 0, mid profile 2, the same as the baseline.

## Data checks per loop

| Check | L0 | L1 | L2 | L3 | L4 | L5 | L6 |
|---|---|---|---|---|---|---|---|
| jobs with no company | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| companies with no board | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| role_summaries with no profile | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| duplicate (company_id, board_job_id) | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| jobs null required fields | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| resumes null required fields | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| jobs empty title | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| jobs broken URL | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| jobs on a description-fetch board with no description | 77 | 77 | 77 | 77 | 77 | 77 | 77 |
| jobs with no ad | 492 | 492 | 492 | 492 | 492 | 492 | 492 |
| jobs without a summary embedding | 488 | 488 | 488 | 488 | 488 | 488 | 488 |
| profiles with no role summaries | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| profiles with no embedding | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| role_summaries placeholder/zero vectors | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| title_embeddings placeholder/zero vectors | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

No count got worse, so nothing was reverted. The three non-zero rows are pending work, not bad data:
- The 77 jobs are on boards whose description fetch hasn't run since the local DB was last synced.
- The 492 jobs with no ad, and the 488 without a summary embedding, are from my two-company test ingest in the earlier run. The nightly
  embed job picks them up.

## Validation removed

| File | Check | Why it wasn't needed |
|---|---|---|
| matching/scoringEvents.ts | payload > 7900 chars | A saved event is at most 100 uuids, about 4,000 chars. If it ever overflowed, pg_notify's error is already caught and logged. |
| matching/scoringEvents.ts | `message.channel !== CHANNEL` | That connection LISTENs to one channel only. |
| jobBoards/search/listFeed.ts | `if (!built.ok) throw` in cachedFirstPage | The query is a hard-coded `{}`, which always parses. |
| ai/embed.ts | `texts.length > MAX_EMBED_TEXTS` | Both callers send at most that many (embedBatchSize, or 1). |
| ai/embed.ts | `texts.length === 0` in embedByBatch | Its only caller never sends an empty batch. |
| ai/embeddings.ts (×2) | `wanted?.length === 0` early return | Production passes null. With `[]` the RPC returns no rows anyway. |
| database/queries/matches.ts | `jobIds.length === 0` in loadMatchCards | Its only caller (scoringStream) already returns on empty. |
| resumes/extractText.ts | `!this.files.has(reader)` in drop | drop runs once per worker, from `once("exit")`. |
| matching/userRoles.ts | `GRADE_WORDS[grade] ?? "any"` | personGrade returns 0–5, and GRADE_WORDS has 6 entries. |
| matching/scoreMatches.ts | `Math.max(1, SCORING_CONNECTIONS - 1)` | The constant is 6. |
| matching/scoreMatches.ts + shortlist.ts | optional `at`, `if (stats.at)`, `stats.at!` | RUN_AT is `least(now(), …)`, which is never null. |
| matching/scoreMatches.ts | `stats.best[i] ?? null` | best has one entry per role on both paths. |
| matching/shortlist.ts | `rows[0]?.removed ?? 0` | REMOVE_SQL always returns exactly one row of counts. |
| api/app.ts | `scheme?.toLowerCase()` | split always returns at least one element. |
| matching/learnWeights.ts (×2) | "no labelled jobs" and "no examples" throws | The only caller (retrainFromUsers) returns early when there's nothing to learn from. |
| frontend App.tsx, JobsPage.tsx, celebrate.ts, flyToTab.ts | IntersectionObserver / ResizeObserver / `.animate?.` / getTotalLength guards | Every targeted browser has these. Checked in headless Chromium: all pages render, with no console errors. |
| frontend App.tsx | `q.trim()`, `query.trim()` and the `if (!id) continue` data-id check | The words are already trimmed when they're set, and observed cards always have data-id. |

## Other cuts, by area

**Worker and API**
- The handlers return their promise instead of wrapping one awaited call.
- The board dispatch uses `Map.groupBy`, with the server tsconfig target raised to ES2024.
- The API and worker share one `stopOnSignals` instead of two copies of the shutdown handler. Checked by starting both locally and
  sending SIGTERM: both stopped cleanly.
- `listMatches` takes the filter query third, so the API passes it straight through.

**Feed and matches**
- One `toJob` builds a job card for both lists. `Match extends FeedJob`, and `MatchRow extends FeedRow`.
- One shared `pageLimit` schema.
- Checked against the real local API: the feed response is byte-identical before and after.

**Matching**
- Dropped `SavingProgress.found`, which only tests read.
- Fixed stale comments: signalsOf → featuresOf, the summary example, EMBED_JOBS, the 7,900-chars reference.

**Profiles and resumes**
- `loadProfile` no longer selects `role_summaries`, which the schema stripped anyway.
- confirmProfile no longer passes an always-empty `unmappedRoles`. The API still answers `[]`, so the response is unchanged.
- ResumeRow no longer carries an unread `file_hash`.

**Embeddings (migration 0126)**
- `unembedded_job_contents` returns only the ad instead of all of raw_data.

**Frontend**
- JobsPage reads the job total from the stats it already gets.
- Dropped unread type fields (`Job.city`, `ResumeStatus.resumeId`, and ResumeProfile's `summary`, `years_experience` and `skills`). The
  server still sends all of them.
- Folded the logo CSS and removed the `img{}` rule, which had no images left after the logo cut.
- The parse timeout throws a plain Error.
- Removed one restating comment.

**Types**
- Un-exported `MatchView`. `filters` and `hooks` are now required, since every caller passes them.

## Local-only migrations waiting for live

All three are applied locally and recorded in `migrations.schema_migrations`. None was run on live.
1. **0125_drop_logos.sql**, from the earlier `cleanup` run: it rebuilds feed_jobs, list_matches and match_cards without logos, and
   drops `companies.logo_path`.
   - Deploy the code with it: the old code still selects `logo`.
   - The `logos` storage bucket's files have to be deleted from the Supabase dashboard (storage refuses SQL deletes).
2. **0126_unembedded_contents_ad_only.sql**: it changes the return type of `unembedded_job_contents` (drop and recreate).
   - Apply it together with this branch's code. The old code reads `raw_data` from it, the new code reads `ad`.
3. Live also has **0123** in effect but not recorded in `schema_migrations`, which stops at 0122 and then 0124. Insert the row by hand,
   or the migration runner will try to apply 0123 again.

## Skipped as risky or not worth it

- **parseResume's `detectFormat` check:** the bytes are re-read from Storage, which is an outside system.
- **scoringEvents' JSON.parse and shape check:** anything that can connect to the database can NOTIFY that channel.
- **`stillMotion` try/catch and JobCard's IntersectionObserver fallback:** jsdom lacks these, so the component tests need them.
- **document-level `closest?.` calls:** event targets there aren't guaranteed to be Elements.
- **embeddings `keys`/`summaries` params:** used only by tests, but the tests need them to scope to their own rows, and removing them
  would mean changing the SQL functions.
- **api/index.ts repeated lambdas, ProfilePage `initials` prop, JobsPage's two "Clear filters" buttons and pill-measuring code:** cutting
  them saves nothing, or the code is clearer as it is.
- **Server still sending `city`, `resumeId` and `unmappedRoles: []`:** removing them would change API responses.
- **Playwright e2e:** not run, because it costs Gemini calls. A headless Chromium smoke test (jobs, how-it-works and privacy pages) was
  run instead, after the frontend changes.

## Needs Karthik

1. **Review and merge** `nightly-cleanup`, which sits on top of `cleanup`. Then apply 0125 and 0126 to live with the deploy, and record
   0123 on live.
2. **Delete the `logos` bucket's files** in the Supabase dashboard.
3. **Revoke the GitHub token embedded in the `origin` remote URL** and switch to a credential helper. I didn't change it, because gh's
   active account is a different one.
4. **`.env.production`'s `sslrootcert`** still points at the old `apply-smart/project/certs/prod-ca.crt` path.
5. **privacy.html and terms.html were deleted** in the `cleanup` run (as asked). There is no Terms of Use page now, if you want one.
6. **This report is a doc in the repo**, which your lean-repo rule normally forbids. You asked for it, so it's committed. Delete it
   after reading if you like.
