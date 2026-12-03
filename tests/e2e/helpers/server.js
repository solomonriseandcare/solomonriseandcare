// The app under test, started by global setup and stopped by global teardown.
//
// Not Playwright's `webServer` option: Playwright 1.65 starts webServer BEFORE
// globalSetup and stops it AFTER globalTeardown (runner: plugin setup tasks run first),
// so the server would boot against a database that doesn't exist yet and the database
// would be dropped under a running server. Starting it here keeps the order right:
// database → accounts → server → tests → server stopped → database dropped.
//
// The server runs exactly as in production (`node server.js`: registry sync, jobs,
// graceful SIGTERM), with NODE_ENV=development so its request log is written to
// test-results/<database>/server.log for debugging a failed run (the run's own output
// directory, helpers/target.js, so two runs side by side never share a file).
//
// "Ready" means this child serves the port, not merely that something answers there:
// an E2E_PORT someone else's server already holds would otherwise pass the health
// check, and the whole suite would run against the wrong app and database. So the port
// is checked before the spawn, and once the child has tried to listen, a probe request
// must turn up in the child's own log (only it writes to that file). Its start-up line
// alone would not prove the answers come from this child. (A failed bind, EADDRINUSE,
// makes server.js log "could not listen" and exit, which shows here as the child exiting
// during start-up.)

import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../../../scripts/lib/dbsetup.mjs';
import { portFree } from './target.js';

/** @param {{outputDir: string}} target */
export const serverLog = ({ outputDir }) => path.join(outputDir, 'server.log');
const READY_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 15_000;

// Whether a process still exists. kill(pid, 0) sends no signal; EPERM means the process
// exists but belongs to another user, which still counts as alive.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The last lines of the server log, put into start-up errors so a failed boot explains
// itself without anyone opening the file.
function logTail(file, lines = 30) {
  if (!existsSync(file)) return '(no server log)';
  return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines).join('\n');
}

/** True when some JSON line of the child's log satisfies `test`. */
function logHas(log, test) {
  if (!existsSync(log)) return false;
  return readFileSync(log, 'utf8')
    .split('\n')
    .some((line) => {
      try {
        return test(JSON.parse(line));
      } catch {
        return false;
      }
    });
}

// The app's start-up line for the port ("SRCA web listening", server.js), matched on
// the port and the word "listening" so a small rewording there does not break runs.
const triedToListen = (log, port) => logHas(log, (e) => e.port === port && /listening/i.test(e.msg ?? ''));

/**
 * Whether the server answering `baseURL` is this child: a request to a page that
 * doesn't exist (so it is request-logged, unlike /api/health) must appear in the
 * child's log under the X-Request-Id the answer carries (src/app.js sets both).
 */
async function answeredByChild(baseURL, log) {
  const res = await fetch(`${baseURL}/e2e-start-probe`, { signal: AbortSignal.timeout(2000) });
  const id = res.headers.get('x-request-id');
  if (!id) return false;
  for (let i = 0; i < 20; i += 1) {
    if (logHas(log, (e) => e.req?.id === id)) return true;
    await sleep(100); // the log line is written as the response finishes
  }
  return false;
}

/**
 * The environment the app under test runs with: the caller's (with .env loaded by
 * global setup), then the run's own port, database and address, and the settings that
 * keep the test server off the network and away from real email and the real AI.
 * @param {{port: number, dbName: string, baseURL: string}} target
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {NodeJS.ProcessEnv}
 */
export function serverEnv({ port, dbName, baseURL }, env = process.env) {
  return {
    ...env,
    NODE_ENV: 'development',
    PORT: String(port),
    DB_NAME: dbName,
    // Origin checks (CSRF, §15) and links in emails must name this server.
    PUBLIC_BASE_URL: baseURL,
    EMAIL_MODE: 'log',
    // The quarterly report's Draft with AI path runs against the mock (house rule 13),
    // never live, whatever .env says: a developer's local live trial (AI_MODE=live with
    // AI_LIVE=on) must not reach the test server. AI_MODE=off is passed through, for
    // quarterly-report.spec.js's "isn't set up yet" path.
    AI_MODE: env.AI_MODE === 'off' ? 'off' : 'mock',
    // No satellite tiles from a developer's .env: specs that test the map stub a tile
    // host themselves. Empty means unset (src/config.js).
    MAP_TILES_URL: env.E2E_MAP_TILES_URL ?? '',
    MAP_TILES_ATTRIBUTION: env.E2E_MAP_TILES_ATTRIBUTION ?? '',
    // Nothing the test server does may leave the machine. A fresh database has no
    // holidays, so holidays.refresh would fetch them from nagerholidays.com at boot:
    // every outbound fetch goes to a closed local port instead (it fails at once and
    // the app keeps weekends only), and only the run's own host is reached directly.
    NODE_USE_ENV_PROXY: '1',
    HTTP_PROXY: 'http://127.0.0.1:9',
    HTTPS_PROXY: 'http://127.0.0.1:9',
    http_proxy: 'http://127.0.0.1:9',
    https_proxy: 'http://127.0.0.1:9',
    NO_PROXY: 'localhost,127.0.0.1,::1',
    no_proxy: 'localhost,127.0.0.1,::1',
  };
}

/**
 * Start `node server.js` on the run's port and database and wait until it says it is
 * listening and /api/health answers. The child's pid goes into E2E_SERVER_PID so
 * teardown can stop it even though it is loaded as a separate module.
 * @param {{port: number, dbName: string, baseURL: string, outputDir: string}} target
 */
export async function startServer(target) {
  const { port, dbName, baseURL } = target;
  if (!(await portFree(port))) {
    throw new Error(`E2E_PORT ${port} is already in use by another process. Choose a free port between 20000 and 29999, or leave E2E_PORT unset to have one picked.`);
  }
  const log = serverLog(target);
  mkdirSync(path.dirname(log), { recursive: true });
  const out = openSync(log, 'w');
  let exited = null;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT_DIR,
    env: serverEnv(target),
    stdio: ['ignore', out, out],
  });
  closeSync(out);
  child.once('exit', (code, signal) => {
    exited = { code, signal };
  });
  process.env.E2E_SERVER_PID = String(child.pid);

  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (exited) throw new Error(`The app exited during start-up (${JSON.stringify(exited)}). Last log lines:\n${logTail(log)}`);
    if (triedToListen(log, port)) {
      let healthy = false;
      try {
        healthy = (await fetch(`${baseURL}/api/health`, { signal: AbortSignal.timeout(2000) })).ok;
      } catch {
        /* not answering yet */
      }
      if (healthy) {
        if (await answeredByChild(baseURL, log).catch(() => false)) return;
        await stopServer();
        throw new Error(`Port ${port} answers, but not from the app this run started (its log has no record of the request): another process took the port. Run again to pick another one. Last log lines:\n${logTail(log)}`);
      }
    }
    await sleep(250);
  }
  await stopServer();
  throw new Error(`The app did not start listening on port ${port} and answer ${baseURL}/api/health within ${READY_TIMEOUT_MS / 1000} s. Last log lines:\n${logTail(log)}`);
}

/** SIGTERM (server.js drains requests and closes its pool), then SIGKILL if it hangs. */
export async function stopServer() {
  const pid = Number(process.env.E2E_SERVER_PID);
  if (!pid || !alive(pid)) return;
  process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (alive(pid) && Date.now() < deadline) await sleep(100);
  if (alive(pid)) process.kill(pid, 'SIGKILL');
  delete process.env.E2E_SERVER_PID;
}
