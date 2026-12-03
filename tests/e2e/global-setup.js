// Before any end-to-end spec runs (runner process, once per `npm run test:e2e`):
//   1. sweep databases and output directories left by finished or crashed runs,
//   2. build this run's own database from empty: roles → schema → seed → seed-demo,
//      with the shared db/ setup code (scripts/lib/dbsetup.mjs), exactly as db:reset
//      and seed:demo do,
//   3. create the test accounts (admin, editor, field) with known passwords and fresh
//      MFA secrets, and hand them to the specs in E2E_USERS,
//   4. start the app on the run's own port against that database.
// global-teardown.js undoes 4 and 2. The port and database name were settled by
// playwright.config.js (helpers/target.js).
//
// Data for the specs travels in process.env: Playwright forks the workers after this
// function returns, and they inherit the runner's environment.

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { ROOT_DIR, loadLocalEnv, resetDatabase, dropDatabase, listDatabases } from '../../scripts/lib/dbsetup.mjs';
import { E2E_DB_PREFIX, RESULTS_DIR, readTarget } from './helpers/target.js';
import { serverLog, startServer } from './helpers/server.js';

// Whether a process still exists (signal 0 checks without sending anything; EPERM means
// it exists under another user).
const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

// A run killed before its teardown (Ctrl-C twice, a crash) cannot drop its database,
// so each run removes srca_e2e_<pid>_* databases whose runner is gone, as the API
// tests' helper does for srca_test_*. A live pid's database belongs to a run in
// progress (someone else's, or a second terminal) and is left alone.
const runnerPid = (name) => Number(new RegExp(`^${E2E_DB_PREFIX}(\\d+)_`).exec(name)?.[1]);
const abandoned = (name) => {
  const pid = runnerPid(name);
  return Boolean(pid) && pid !== process.pid && !pidAlive(pid);
};

// Drop every srca_e2e_<pid>_* database whose runner process has gone. A drop that fails
// (someone still connected) is ignored: the next run tries again.
async function sweepAbandoned(adminUrl) {
  for (const name of await listDatabases({ adminUrl, prefix: E2E_DB_PREFIX })) {
    if (abandoned(name)) await dropDatabase({ adminUrl, dbName: name }).catch(() => {});
  }
}

// Each run writes into test-results/<database>/ (helpers/target.js), which Playwright
// empties only when a run with that same name starts. Removing finished runs' folders
// here keeps the old behaviour (one run's traces and server log, kept until the next
// run) without ever touching a run still in progress.
function sweepOutputDirs() {
  let names = [];
  try {
    names = readdirSync(RESULTS_DIR);
  } catch {
    return; // no test-results yet
  }
  for (const name of names) {
    if (abandoned(name)) rmSync(path.join(RESULTS_DIR, name), { recursive: true, force: true });
  }
}

// The accounts are written by one process and read by the server, so both must use
// the same MFA_ENC_KEY (the secret is encrypted at rest, §15). Without a .env, each
// process would otherwise invent its own random key and no code would ever verify.
function shareSecrets() {
  process.env.MFA_ENC_KEY ||= randomBytes(32).toString('base64');
  process.env.SESSION_SECRET ||= randomBytes(32).toString('base64');
  process.env.IP_HASH_SALT ||= randomBytes(32).toString('base64');
}

/**
 * The environment create-users.mjs runs with. NODE_ENV=test: silent logger (stdout
 * carries only the JSON) and cheap bcrypt (cost 4); the server checks any cost the hash
 * records. AI_MODE=off: the script uses no AI, and src/config.js refuses AI_MODE=live
 * under NODE_ENV=test, so a developer's local live trial in .env (AI_MODE=live with
 * AI_LIVE=on) would otherwise stop the whole run here.
 * @param {string} dbName
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {NodeJS.ProcessEnv}
 */
export function usersEnv(dbName, env = process.env) {
  return { ...env, NODE_ENV: 'test', DB_NAME: dbName, DB_POOL_MAX: '2', AI_MODE: 'off' };
}

// Run tests/e2e/helpers/create-users.mjs against this run's database. It prints JSON
// (the accounts with their passwords and MFA secrets) as its last line of output, which
// becomes E2E_USERS for signIn() and testUser().
function createUsers(dbName) {
  const out = execFileSync(process.execPath, [path.join('tests', 'e2e', 'helpers', 'create-users.mjs')], {
    cwd: ROOT_DIR,
    env: usersEnv(dbName),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const last = out.trim().split('\n').pop();
  return JSON.parse(last);
}

export default async function globalSetup() {
  loadLocalEnv();
  shareSecrets();
  const target = readTarget();
  const adminUrl = process.env.DB_ADMIN_URL;
  if (!adminUrl) throw new Error('DB_ADMIN_URL is not set (see .env.example): the end-to-end run builds its own database.');

  const started = Date.now();
  await sweepAbandoned(adminUrl);
  sweepOutputDirs();
  await resetDatabase({
    adminUrl,
    dbName: target.dbName,
    appUser: process.env.DB_USERNAME ?? 'srca_app',
    appPassword: process.env.DB_PASSWORD,
    files: ['schema.sql', 'seed.sql', 'seed-demo.sql'],
  });
  process.env.E2E_USERS = JSON.stringify(createUsers(target.dbName));
  await startServer(target);
  console.log(`[e2e] ${target.baseURL} on database ${target.dbName} ready in ${((Date.now() - started) / 1000).toFixed(1)} s (log: ${path.relative(ROOT_DIR, serverLog(target))})`);
}
