// Where one end-to-end run lives: its own port and its own database.
//
// The choice is made once, in the Playwright runner process, when playwright.config.js
// first loads, and written into the environment (E2E_PORT, E2E_DB_NAME, E2E_BASE_URL).
// That is the only way every party agrees on it: global setup and teardown run in the
// runner process, the server is spawned from it, and the workers are forked from it
// later and re-evaluate the config file themselves, so a value computed afresh in each
// of them would differ. Reading the environment first makes the later loads reuse it.
//
// Defaults are a free port and a database named after the runner's process id, so two
// engineers (or two terminals) can run the suite at the same time without colliding,
// and a crashed run's database can be recognised and swept (global-setup.js). The
// run's files (server log, traces, screenshots) go in test-results/<database>/ for the
// same reason: Playwright empties its output directory when a run starts, so a shared
// one would be wiped under a run still in progress.

import net from 'node:net';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const E2E_DB_PREFIX = 'srca_e2e_';
export const RESULTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'test-results');

// Team rule: personal servers live on 20000-29999. 8080 is the real app's default, so
// an E2E run there could talk to (and reset the data behind) someone's dev server.
const PORT_MIN = 20000;
const PORT_MAX = 29999;
const FORBIDDEN_PORT = 8080;

// Only names in the srca_e2e family may be used: global setup DROPS and rebuilds the
// database, so a typo pointing at "srca" or a personal srca_<name> database would
// destroy someone's data.
const SAFE_E2E_DB = /^srca_e2e(_[a-z0-9_]{1,40})?$/;

/**
 * True when nothing answers on the port and we could bind it ourselves.
 * @param {number} port
 */
export async function portFree(port) {
  // Something already listening (on any address) accepts the connection.
  const answers = await new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const done = (answered) => {
      socket.destroy();
      resolve(answered);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(500, () => done(false));
  });
  if (answers) return false;
  // Bound but not listening yet, or reserved: the server's own listen() would fail too.
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, () => server.close(() => resolve(true)));
  });
}

// Up to 50 random tries in the team range; random rather than sequential so two runs
// started together are unlikely to race for the same port.
async function pickPort() {
  for (let i = 0; i < 50; i += 1) {
    const port = PORT_MIN + Math.floor(Math.random() * (PORT_MAX - PORT_MIN + 1));
    if (port !== FORBIDDEN_PORT && (await portFree(port))) return port;
  }
  throw new Error(`No free port found between ${PORT_MIN} and ${PORT_MAX} for the end-to-end server.`);
}

/**
 * Settle this run's port, database and base URL (once per run; later calls and the
 * workers read them back from the environment).
 * @returns {Promise<ReturnType<typeof readTarget>>}
 */
export async function chooseTarget() {
  if (!process.env.E2E_PORT) process.env.E2E_PORT = String(await pickPort());
  if (!process.env.E2E_DB_NAME) process.env.E2E_DB_NAME = `${E2E_DB_PREFIX}${process.pid}_${randomBytes(3).toString('hex')}`;
  const target = readTarget();
  process.env.E2E_BASE_URL = target.baseURL;
  return target;
}

/**
 * The run's port, database, base URL and output directory as chosen by chooseTarget().
 * Throws when they are missing or unsafe, so nothing can fall back to port 8080 or the
 * "srca" database.
 * @returns {{port: number, dbName: string, baseURL: string, outputDir: string}}
 */
export function readTarget() {
  const port = Number(process.env.E2E_PORT);
  const dbName = process.env.E2E_DB_NAME ?? '';
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === FORBIDDEN_PORT) {
    throw new Error(`E2E_PORT must be a free port other than ${FORBIDDEN_PORT} (got "${process.env.E2E_PORT}").`);
  }
  if (!SAFE_E2E_DB.test(dbName)) {
    throw new Error(`E2E_DB_NAME must look like srca_e2e or srca_e2e_<something> (got "${dbName}"): the run drops and rebuilds it.`);
  }
  return { port, dbName, baseURL: `http://localhost:${port}`, outputDir: path.join(RESULTS_DIR, dbName) };
}
