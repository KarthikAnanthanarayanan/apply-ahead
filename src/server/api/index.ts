import { serve } from "@hono/node-server";
import { startBoss, stopOnSignals } from "../worker/boss.js";
import { API_BOSS_OPTIONS } from "../worker/queues.js";
import { createApp, readCorsOrigins } from "./app.js";

// 1. SETTINGS
const port = Number(process.env.PORT || process.env.API_PORT || 3001); // many hosts choose the port and pass it as PORT
const corsOrigins = readCorsOrigins(process.env.CORS_ORIGINS); // https://applyahead.com.au

// 2. QUEUE: slow work (parsing resumes, preparing matches) is handed to the worker through it
const boss = await startBoss(API_BOSS_OPTIONS);

// 3. START, and stop cleanly on Ctrl+C or a deploy
const app = createApp(boss, corsOrigins); // every route is listed in app.ts
const server = serve({ fetch: app.fetch, port, serverOptions: { keepAliveTimeout: 620_000 } });
stopOnSignals(boss, { before: () => server.close() });
