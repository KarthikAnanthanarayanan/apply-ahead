import { defineConfig, loadEnv } from "vite";
import dotenv from "dotenv";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { absoluteTags, robotsTxt, siteUrlFrom, sitemapXml } from "../../../src/frontend/site/siteFiles.ts";
import { assertLocalUrls, assertProductionUrls } from "../../../src/env/frontend.ts";

// project/frontend: the app's root, where index.html and public/ are, whichever folder Vite runs from. The code is in
// src/frontend, which index.html's /frontend/main.tsx names. Its .env files are in secrets/frontend.
const root = fileURLToPath(new URL("..", import.meta.url));
const frontend = fileURLToPath(new URL("../../../src/frontend/", import.meta.url));
const envDir = fileURLToPath(new URL("../../../secrets/frontend", import.meta.url));
const serverEnvDir = fileURLToPath(new URL("../../../secrets/server", import.meta.url));

export default defineConfig(({ mode, command }) => {
  // Vite reads .env.production only for --mode production; every other mode (development, vitest's test) reads
  // .env.local, and must stay on the local Supabase and API.
  const env = loadEnv(mode, envDir, "VITE_");
  const serverEnvFile = `${serverEnvDir}/.env.${mode === "production" ? "production" : "local"}`;
  const serverEnv = dotenv.config({ path: serverEnvFile, processEnv: {}, quiet: true }).parsed;
  const settings = { ...serverEnv, ...process.env, ...env };
  if (mode !== "production") assertLocalUrls(`vite --mode ${mode}`, settings);
  else if (command === "build") assertProductionUrls(settings);
  const siteUrl = siteUrlFrom(env.VITE_SITE_URL);
  // A visitor's first screen is the newest 30 jobs, so their request starts with the page's own, before the app's code
  // has arrived. Not for someone who may be signed in (a stored Supabase session): their More roles leaves out their
  // matches. The app's own request for the same URL (App's job lists, no search or filters) takes the preloaded response.
  const feed = JSON.stringify(`${env.VITE_API_URL ?? ""}/api/jobs/more?`);
  const feedPreload = `<script>try{if(!Object.keys(localStorage).some(function(k){return /^sb-.+-auth-token/.test(k)})){var l=document.createElement("link");l.rel="preload";l.as="fetch";l.crossOrigin="anonymous";l.href=${feed};document.head.appendChild(l)}}catch(e){}</script>`;
  const proxy = { "/api": { target: process.env.API_PROXY_TARGET ?? "http://localhost:3001", changeOrigin: true } };
  return {
    root,
    cacheDir: fileURLToPath(new URL("../../node_modules/.vite", import.meta.url)), // with the packages, not under root
    envDir,
    resolve: { alias: [{ find: /^\/frontend\//, replacement: frontend }] },
    plugins: [
      react(),
      {
        name: "site-files",
        transformIndexHtml: (html) => html.replace("<!-- site-tags -->", absoluteTags(siteUrl)),
        generateBundle() {
          this.emitFile({ type: "asset", fileName: "robots.txt", source: robotsTxt(siteUrl) });
          if (siteUrl) this.emitFile({ type: "asset", fileName: "sitemap.xml", source: sitemapXml(siteUrl) });
        },
      },
      // Figtree and Inter come with the app (app.css), not from Google; preloading them starts their download with the
      // page's, so the text swaps to them before the first paint more often than not.
      {
        name: "font-preloads",
        apply: "build",
        transformIndexHtml: {
          order: "post",
          handler: (html, { bundle }) => {
            const fonts = Object.keys(bundle ?? {}).filter((file) => /^assets\/(inter|figtree)-latin-wght-normal-.*\.woff2$/.test(file));
            const links = fonts
              .map((file) => `<link rel="preload" href="/${file}" as="font" type="font/woff2" crossorigin />`)
              .join("\n    ");
            return html.replace("<!-- font-preloads -->", links);
          },
        },
      },
      { name: "feed-preload", transformIndexHtml: (html) => html.replace("<!-- feed-preload -->", feedPreload) },
    ],
    server: { port: 5173, proxy, fs: { allow: [fileURLToPath(new URL("../..", import.meta.url)), frontend] } }, // project/ (root and the packages) and the code
    preview: { port: 4173, proxy },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: ["tests/setup.ts"],
      dir: frontend,
      include: ["**/*.test.{ts,tsx}"],
    },
  };
});
