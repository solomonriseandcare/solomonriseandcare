// Disposable database per test process (§21.1). `npm test` runs each test file in its
// own process (four at a time), so each file gets its own database named
// srca_test_<pid>_<random> and parallel runs, or several engineers testing at once,
// never see each other's rows.
//
// It must run BEFORE anything imports src/config.js, because config reads DB_NAME and
// NODE_ENV once. Test files therefore import the app only through tests/helpers/app.js
// (dynamic import after setup), never statically.

import { after } from 'node:test';
import { randomBytes } from 'node:crypto';
import { loadLocalEnv, resetDatabase, dropDatabase, listDatabases } from '../../scripts/lib/dbsetup.mjs';

const PREFIX = 'srca_test_';

let current = null;
const teardowns = [];

// True while a process with this id exists. EPERM means it exists but belongs to
// another user, which still counts as alive.
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// A crashed or interrupted run cannot drop its database (exit handlers cannot await),
// so each new run removes databases whose owning process is gone. Databases of live
// processes (another test run going on right now) are left alone. The check uses this
// machine's process ids, so it is only safe while one machine uses the Postgres server:
// a run on another machine (or in a container with its own process ids) looks dead
// here, and its database would be dropped mid-run (dropDatabase uses WITH (FORCE)).
async function sweepAbandoned(adminUrl) {
  const names = await listDatabases({ adminUrl, prefix: PREFIX });
  for (const name of names) {
    const pid = Number(/^srca_test_(\d+)_/.exec(name)?.[1]);
    if (pid && pid !== process.pid && !pidAlive(pid)) {
      await dropDatabase({ adminUrl, dbName: name }).catch(() => {});
    }
  }
}

/**
 * Register work to run before the database is dropped (e.g. closing the app's pool).
 * @param {() => Promise<void>|void} fn
 */
export function registerTeardown(fn) {
  teardowns.push(fn);
}

/**
 * Drop this process's test database (after running registered teardowns). Runs
 * automatically after the file's tests; call it yourself only outside node:test.
 */
export async function cleanupTestDb() {
  if (!current) return;
  const { adminUrl, name } = current;
  current = null;
  for (const fn of teardowns.splice(0).reverse()) await fn();
  await dropDatabase({ adminUrl, dbName: name });
}

/**
 * Create (once per process) a fresh database built from db/roles.sql, schema.sql and
 * seed.sql, and point this process at it: DB_NAME, DB_POOL_MAX=3, NODE_ENV=test.
 * @param {{ files?: string[] }} [opts] extra files after seed.sql, e.g. ['seed-demo.sql']
 * @returns {Promise<{ name: string, adminUrl: string }>}
 */
export async function useTestDb({ files = [] } = {}) {
  if (current) return current;
  loadLocalEnv();
  const adminUrl = process.env.DB_ADMIN_URL;
  if (!adminUrl) throw new Error('DB_ADMIN_URL is not set: tests need a Postgres superuser URL (see .env.example).');

  // The pid in the name is what sweepAbandoned reads to tell a live run from a dead one.
  const name = `${PREFIX}${process.pid}_${randomBytes(4).toString('hex')}`;
  await sweepAbandoned(adminUrl);
  // resetDatabase (scripts/lib/dbsetup.mjs) creates the database, runs db/roles.sql
  // (the app role and its password), then the files listed here in order: the same
  // path db:reset takes, so tests run on the real schema and reference data.
  await resetDatabase({
    adminUrl,
    dbName: name,
    appUser: process.env.DB_USERNAME ?? 'srca_app',
    appPassword: process.env.DB_PASSWORD,
    files: ['schema.sql', 'seed.sql', ...files],
  });

  process.env.NODE_ENV = 'test';
  process.env.DB_NAME = name;
  // 3 per file × 4 files in parallel stays well under the server's connection cap.
  process.env.DB_POOL_MAX = '3';
  // Settings a developer's .env may hold for local browsing (a satellite tile key, a
  // sender, Cost Explorer) never leak into tests: empty means unset, so the documented
  // defaults apply. A test opts in with createTestApp({ env: { MAP_TILES_URL: … } }).
  for (const key of ['MAP_TILES_URL', 'MAP_TILES_ATTRIBUTION', 'MAIL_FROM', 'MAIL_FROM_NAME', 'MAIL_REPLY_TO', 'COST_EXPLORER', 'AI_MODE', 'AI_LIVE', 'AI_MOCK_SCENARIO', 'ANTHROPIC_API_KEY', 'HOLIDAYS_FETCH', 'EMAIL_LINK_SECRET']) {
    process.env[key] = '';
  }

  current = { name, adminUrl };
  // node:test runs this after the file's last test: teardowns first (the app's pool),
  // then the drop.
  after(cleanupTestDb);
  return current;
}
