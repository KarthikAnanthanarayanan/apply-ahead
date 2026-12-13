<img alt="Apply Ahead architecture, every row left to right: weekly discovery, nightly dispatch, the 13 sync queues and their workers, every sync job's steps, after the syncs, nightly recalibration, sign in, resume upload and parse, profile, scoring, signed-in and signed-out requests, board request rules, Gemini limits, worker process and database connections" src="project/config/architecture.svg" />

```
apply-ahead/
├── database/            Postgres: migrations and the queries the server runs
├── frontend/            the React web app
├── project/             repo-wide npm scripts, config (env, Prettier, Supabase) and this diagram
└── server/
    ├── project/config/  the server's tsconfig
    └── src/
        ├── api/         the HTTP API the web app calls: app and routes, middleware, live scoring stream
        ├── worker/      the background process: pg-boss queues and the nightly schedule
        ├── jobBoards/   getting jobs from external job boards
        │   ├── clients/     fetchJobs: picks the job board's client
        │   │   ├── boards/      one client per job board's API (Greenhouse, Lever, Workday...)
        │   │   └── common/      what every client shares: HTTP requests, types, per-board concurrency
        │   ├── discovery/   finds companies' boards in Common Crawl, weekly
        │   ├── ingest/      turns a board's listing into stored jobs: titles, ad text, facts, metadata, location
        │   └── search/      the job feed and its filters, as the API lists them
        ├── matching/    scores jobs against a user's profile and retrains the match model nightly
        ├── resumes/     resume upload, text extraction and parsing into a profile
        ├── ai/          Gemini: the client, text generation and embeddings
        └── shared/      env settings, the database pool and small utils
```

Every folder under `server/src` keeps its tests in its own `tests/`.
