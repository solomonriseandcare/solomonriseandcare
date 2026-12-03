// After the last spec (and also when global setup failed half-way: Playwright runs the
// teardown file regardless): stop the app, then drop the run's database. In that
// order, so the server never sees its connections cut from under a request.
//
// E2E_KEEP_DB=1 keeps the database for poking at after a failure; the next run's
// sweep (global-setup.js) removes it once this runner's pid is gone.

import { dropDatabase, loadLocalEnv } from '../../scripts/lib/dbsetup.mjs';
import { readTarget } from './helpers/target.js';
import { stopServer } from './helpers/server.js';

export default async function globalTeardown() {
  await stopServer();
  // .env gives DB_ADMIN_URL here; the run's database name comes from the environment
  // playwright.config.js set (helpers/target.js).
  loadLocalEnv();
  const { dbName } = readTarget();
  if (process.env.E2E_KEEP_DB === '1') {
    console.log(`[e2e] kept database ${dbName} (E2E_KEEP_DB=1)`);
    return;
  }
  await dropDatabase({ adminUrl: process.env.DB_ADMIN_URL, dbName });
}
