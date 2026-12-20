import { baseURL } from "../../../src/frontend/project/e2e/env.ts";
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "../../../src/frontend/project/e2e",
  outputDir: "../test-results",
  timeout: 10 * 60 * 1000,
  expect: { timeout: 15 * 1000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL,
    actionTimeout: 60 * 1000,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } },
    { name: "tablet", use: { ...devices["Desktop Chrome"], viewport: { width: 768, height: 1024 }, hasTouch: true } },
    { name: "phone", use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  ],
  webServer: {
    command: "npm run frontend:local",
    cwd: "../..", // project/
    url: baseURL,
    reuseExistingServer: true,
  },
});
