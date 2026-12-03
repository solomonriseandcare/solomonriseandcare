// End-to-end tests (§21.2): Chromium with "Pixel 7" emulation by default, because field
// staff use low-cost Android phones and the public site is used on phones as much as
// on desktops. Specs named *.desktop.spec.js run in a desktop Chromium project instead
// (public menus, admin screens); a phone spec can still switch one block to a desktop
// viewport with test.use.
//
// Each run is self-contained and parallel-safe: its own free port (20000-29999, never
// 8080) and its own database (srca_e2e_<pid>_<random>, never "srca"), built from empty
// by global setup with the demo seed and test accounts, served by `node server.js`,
// and dropped by global teardown. Its files (server.log, traces, screenshots) go in
// test-results/<database>/, because Playwright empties the output directory when a run
// starts and a shared one would be wiped under another run still going. See
// tests/e2e/helpers/target.js and server.js.
//   npm run test:e2e
//   npm run test:e2e -- tests/e2e/offline.spec.js
//   E2E_KEEP_DB=1 npm run test:e2e        (keep the database after the run)
//   E2E_PORT=28191 E2E_DB_NAME=srca_e2e_me npm run test:e2e   (choose them yourself)

//
// The server the specs talk to runs with the same outbound block as
// scripts/lib/outbound-block.mjs (tests/e2e/helpers/server.js sets the values itself):
// AI mocked, email logged, no call leaves the machine. Accessibility checks use
// @axe-core/playwright with the WCAG 2.0 to 2.2 A and AA rule tags (tests/e2e/helpers/axe.js).

import { defineConfig, devices } from '@playwright/test';
import { chooseTarget } from './tests/e2e/helpers/target.js';

// Top-level await: the port and database are picked (and the output folder named after
// the database) before Playwright reads the config, so every worker agrees on them.
const { baseURL, outputDir } = await chooseTarget();
const DESKTOP_SPECS = /\.desktop\.spec\.js$/;

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir,
  globalSetup: './tests/e2e/global-setup.js',
  globalTeardown: './tests/e2e/global-teardown.js',
  // One worker: the specs share one server and database, and the sign-in rate limit is
  // per IP, so parallel workers would only make failures order-dependent.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: process.env.CI ? 'line' : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // The browser's clock reads Solomon Islands time, like the seeded staff_time_zone
    // (the server's "today") and the field phones it stands in for. On the test
    // machine's own zone the two "todays" differ for most of the day, and a check-in
    // the server calls due today would be "upcoming" on the phone.
    timezoneId: 'Pacific/Guadalcanal',
  },
  projects: [
    { name: 'pixel-7', use: { ...devices['Pixel 7'] }, testIgnore: DESKTOP_SPECS },
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testMatch: DESKTOP_SPECS },
  ],
});
