// End-to-end tests (§21.2): Chromium with "Pixel 7" emulation, because field staff use
// low-cost Android phones and the public site is used on phones as much as desktops.
// Tests that need a desktop layout (dropdown menus) set their own viewport.
//
// The web server gets its own database and port so an E2E run never touches an
// engineer's database or the shared "srca" one. The database is rebuilt from empty on
// every run (db:reset + seed:demo), so tests can rely on the seeded state.
//   npm run test:e2e
//   E2E_PORT=28191 E2E_DB_NAME=srca_e2e_me npm run test:e2e   (two runs side by side)

import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 28090);
const dbName = process.env.E2E_DB_NAME ?? 'srca_e2e';
const baseURL = `http://localhost:${port}`;

// Specs read these to run scripts (create-admin) against the same database and origin.
process.env.E2E_DB_NAME = dbName;
process.env.E2E_BASE_URL = baseURL;

export default defineConfig({
  testDir: 'tests/e2e',
  // One worker: the tests share one server and database, and the sign-in rate limit is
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
  },
  projects: [{ name: 'pixel-7', use: { ...devices['Pixel 7'] } }],
  webServer: {
    command: 'npm run db:reset && npm run seed:demo && node server.js',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      NODE_ENV: 'development',
      PORT: String(port),
      DB_NAME: dbName,
      PUBLIC_BASE_URL: baseURL,
      EMAIL_MODE: 'log',
    },
  },
});
