# scoring

In: a user's confirmed profile and every open job's embeddings.
Out: the user's matches in `job_matches`, with progress events to the API as they're saved. SQL only, no Gemini.

1. `matchFormula.ts` — the signals, the model's weights, and the curve from evidence to a 0-100 score
2. `modelInUse.ts` — the newest saved match model (`match_models`), or `matchFormula.ts`'s
3. `scoringSql.ts` — the one statement that scores every open job for a user and saves their Yours list
4. `scoreMatches.ts` — a user's scoring run: reads their profile, runs a full or incremental score, saves the matches
5. `scoringEvents.ts` — runs `scoreMatches` for the worker and relays its progress to the API through Postgres NOTIFY
