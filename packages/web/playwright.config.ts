// P-233 — Playwright configuration for the end-to-end flow.
//
// The suite runs the web app's own dev server and answers /api/** and the socket inside
// the browser (e2e/helpers.ts), because a real run needs Docker and a model (ADR-118).
//
// P-237 — the perf budgets run in their OWN config
// (playwright.perf.config.ts) because Playwright's `webServer` is a
// top-level option: a perf project inside this file would drag the preview
// server into every e2e run, and the preview server needs a build.

import { defineConfig, devices } from '@playwright/test';

const PORT = 5174;
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    screenshot: 'only-on-failure',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `bunx vite --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
