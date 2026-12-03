// Direct reads of the run's database, for assertions about what the server stored
// (rows, bytes) that no screen shows yet, and for state the sign-in helper needs.
//
//   import { query, closeDb } from './helpers/db.js';
//   const rows = await query('select id from field_reports where submitted_by = $1', [userId]);
//   test.afterAll(closeDb);
//
// It connects with the local superuser URL (DB_ADMIN_URL), not as srca_app: a test must
// be able to read anything (media_blobs, audit_log) whatever the app role is granted,
// and the database is a throwaway one. Specs should only READ here; changing data
// behind the app's back would test a state the app can't produce.

import pg from 'pg';
import { loadLocalEnv } from '../../../scripts/lib/dbsetup.mjs';
import { readTarget } from './target.js';

// Same conventions as src/db.js (docs/CONVENTIONS.md): bigint ids and counts arrive as
// numbers and dates as 'YYYY-MM-DD' strings, so assertions compare like with like.
const INT8 = 20;
const DATE = 1082;
const types = {
  getTypeParser(oid, format) {
    if (oid === INT8) return (v) => (v === null ? null : Number(v));
    if (oid === DATE) return (v) => v;
    return pg.types.getTypeParser(oid, format);
  },
};

// One small pool per worker process, made on first use.
let pool = null;

function connect() {
  if (pool) return pool;
  loadLocalEnv();
  const adminUrl = process.env.DB_ADMIN_URL;
  if (!adminUrl) throw new Error('DB_ADMIN_URL is not set (see .env.example): end-to-end assertions read the database directly.');
  const url = new URL(adminUrl);
  url.pathname = `/${readTarget().dbName}`;
  // allowExitOnIdle: a spec that forgets closeDb() must not keep its worker alive.
  pool = new pg.Pool({ connectionString: url.toString(), max: 2, types, allowExitOnIdle: true, application_name: 'srca-e2e' });
  return pool;
}

/**
 * Run one parameterized statement ($1, $2 …) and return its rows.
 * @param {string} sql
 * @param {unknown[]} [params]
 * @returns {Promise<any[]>}
 */
export async function query(sql, params = []) {
  const { rows } = await connect().query(sql, params);
  return rows;
}

/** Close the pool (call from test.afterAll). */
export async function closeDb() {
  const p = pool;
  pool = null;
  await p?.end();
}
