import { createHash } from "node:crypto";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { absoluteTags, robotsTxt, siteUrlFrom, sitemapXml } from "../../../src/frontend/pages/jobs/helpers/siteFiles.ts";
import { assertLocalUrls, assertProductionUrls } from "../../../src/env/frontend.ts";

// project/frontend: the app's root, where index.html and public/ are, whichever folder Vite runs from. The code is in
// src/frontend, which index.html's /frontend/App.tsx names. Its .env files are in secrets/frontend.
const root = fileURLToPath(new URL("..", import.meta.url));
const frontend = fileURLToPath(new URL("../../../src/frontend/", import.meta.url));
const envDir = fileURLToPath(new URL("../../../secrets/frontend", import.meta.url));

export default defineConfig(({ mode, command }) => {
  // Vite reads .env.production only for --mode production; every other mode (development, vitest's test) reads
  // .env.local, and must stay on the local Supabase and API.
  const env = loadEnv(mode, envDir, "VITE_");
  if (mode !== "production") assertLocalUrls(`vite --mode ${mode}`, { ...env, API_PROXY_TARGET: process.env.API_PROXY_TARGET });
  else if (command === "build") assertProductionUrls(env);
  const siteUrl = siteUrlFrom(env.VITE_SITE_URL);
  // A visitor's first screen is the newest 30 jobs, so their request starts with the page's own, before the app's code
  // has arrived. Not for someone who may be signed in (a stored Supabase session): their More roles leaves out their
  // matches. The app's own request for the same URL (App's job lists, no search or filters) takes the preloaded response.
  const feed = JSON.stringify(`${env.VITE_API_URL ?? ""}/api/jobs/more?`);
  const feedPreload = `<script>try{if(/^(#jobs)?$/.test(location.hash)&&!Object.keys(localStorage).some(function(k){return /^sb-.+-auth-token/.test(k)})){var l=document.createElement("link");l.rel="preload";l.as="fetch";l.crossOrigin="anonymous";l.href=${feed};document.head.appendChild(l)}}catch(e){}</script>`;
  const proxy = { "/api": { target: process.env.API_PROXY_TARGET ?? "http://localhost:3001", changeOrigin: true } };
  return {
    root,
    cacheDir: fileURLToPath(new URL("../../node_modules/.vite", import.meta.url)), // with the packages, not under root
    envDir,
    resolve: { alias: [{ find: /^\/frontend\//, replacement: frontend }] },
    plugins: [
      react(),
      {
        name: "one-app",
        apply: "serve",
        transformIndexHtml: {
          order: "pre",
          handler: (html) => html.replace("/frontend/App.tsx", `/@fs/${frontend.replace(/\\/g, "/").replace(/^\//, "")}App.tsx`),
        },
      },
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
      // The browser runs only the site's own code and the script above, and talks only to our API and Supabase.
      {
        name: "content-security-policy",
        apply: "build",
        transformIndexHtml: {
          order: "post",
          handler: (html) => {
            const inline = createHash("sha256")
              .update(feedPreload.replace(/<\/?script>/g, ""))
              .digest("base64");
            const policy = [
              "default-src 'self'",
              `script-src 'self' 'sha256-${inline}'`,
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data:",
              `connect-src 'self' ${env.VITE_API_URL ?? ""} ${env.VITE_SUPABASE_URL}`,
              "object-src 'none'",
              "base-uri 'none'",
              "form-action 'self'",
            ].join("; ");
            return html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
          },
        },
      },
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
