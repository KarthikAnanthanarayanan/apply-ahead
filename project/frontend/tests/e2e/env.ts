import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { assertLocalUrls } from "../../../../src/env/frontend";

// The e2e tests run only against the local stack: they read the server's and the frontend's .env.local by name, never
// .env.production, and stop here, before Playwright starts a browser or the dev server, if any frontend URL isn't local.
// project/frontend/config/playwright.config.ts imports this first.
const root = fileURLToPath(new URL("../../../..", import.meta.url));
const read = (file: string) => parse(readFileSync(`${root}${file}`));

export const serverEnv = read("secrets/server/.env.local");
export const frontendEnv = read("secrets/frontend/.env.local");
export const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:5173";

assertLocalUrls("the e2e tests", { ...frontendEnv, E2E_BASE_URL: baseURL });
