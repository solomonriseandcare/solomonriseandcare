// The single Knex instance (pg driver) used by every service. The app connects only as
// srca_app (§5.4): it can read and write app tables but cannot change the schema or
// rewrite the audit log, so a bug or injection cannot escalate to DDL.
//
// Every query goes through Knex's builder or db.raw with ? placeholders, so values are
// sent as bound parameters, never pasted into SQL text. Sessions (connect-pg-simple)
// share the same pool through pgPoolAdapter below. Pool size: DB_POOL_MAX (10 by
// default) per app server; routes/media.js caps file reads at 3 of them so pages and
// the field sync always have a connection.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import knexFactory from 'knex';
import pg from 'pg';
import config, { ROOT_DIR } from './config.js';
import logger from './logger.js';

// bigint identity keys and count(*) arrive as strings by default. Our ids stay far
// below 2^53, so numbers are safe and spare every caller from comparing '12' with 12.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number.parseInt(v, 10));
// `date` columns (due dates, visit dates) are calendar days, not instants. The default
// parser turns them into a Date at local midnight, which shifts by a day depending on
// the server's time zone; keep them as 'YYYY-MM-DD' strings instead.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

/**
 * TLS to RDS (DB_SSL=true). RDS certificates are signed by Amazon's RDS certificate
 * authorities, which are not in Node's default trust store. We verify the server
 * certificate rather than turning verification off: the public AWS bundle
 * (https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem) is committed at
 * certs/rds-global-bundle.pem by the deploy phase and passed as `ca`. If the file is
 * absent we still verify, against Node's store plus NODE_EXTRA_CA_CERTS, and warn.
 */
function sslOptions() {
  if (!config.db.ssl) return false;
  const bundle = path.join(ROOT_DIR, 'certs', 'rds-global-bundle.pem');
  if (existsSync(bundle)) return { rejectUnauthorized: true, ca: readFileSync(bundle, 'utf8') };
  logger.warn({ bundle }, 'DB_SSL is on but the RDS CA bundle is missing; relying on NODE_EXTRA_CA_CERTS');
  return { rejectUnauthorized: true };
}

/** Longest a single statement from the app may run (ms). */
export const STATEMENT_TIMEOUT_MS = 30_000;
/** Longest a transaction may sit idle between statements before Postgres ends it (ms). */
export const IDLE_IN_TRANSACTION_MS = 60_000;

/** @type {import('knex').Knex} */
export const db = knexFactory({
  client: 'pg',
  connection: {
    host: config.db.host,
    port: config.db.port,
    database: config.db.name,
    user: config.db.user,
    password: config.db.password,
    ssl: sslOptions(),
    application_name: 'srca-web',
    // JIT off for this app's sessions: the progress views call checkin_due_dates() per
    // rule, the planner's cost estimate for that crosses jit_above_cost, and Postgres
    // then spent ~350 ms compiling for a query that runs in under 1 ms (measured in
    // phase 3 on the Project board). Our queries are small OLTP reads that never
    // repay JIT. Sent in the startup packet, so it costs no extra round trip.
    //
    // statement_timeout / idle_in_transaction_session_timeout (harden note SB-12): no
    // single query, and no transaction left open between queries, can hold one of the
    // pool's few connections for long. The app's slowest statements (CSV exports, the
    // progress views, the CMS registry sync at boot) run in well under a second on the
    // demo data; 30 s is two orders of magnitude of room. A cancelled statement is
    // answered as a 503 "try again shortly" (middleware/errors.js). Scripts that
    // connect as the admin role (migrations, resets) do not use this pool.
    options: `-c jit=off -c statement_timeout=${STATEMENT_TIMEOUT_MS} -c idle_in_transaction_session_timeout=${IDLE_IN_TRANSACTION_MS}`,
  },
  // min 0 lets idle connections close, which matters with two instances sharing a
  // db.t4g.micro's limited connection slots.
  pool: { min: 0, max: config.db.poolMax },
  acquireConnectionTimeout: 10_000,
});

/**
 * A minimal pg.Pool look-alike over Knex's pool, so connect-pg-simple (sessions) shares
 * the same connections and limits instead of opening a second pool of its own.
 * @type {{ query: (text: string, params?: unknown[]) => Promise<import('pg').QueryResult> }}
 */
export const pgPoolAdapter = {
  async query(text, params = []) {
    const conn = await db.client.acquireConnection();
    try {
      return await conn.query(text, params);
    } finally {
      await db.client.releaseConnection(conn);
    }
  },
};

/** Close every pooled connection (tests and graceful shutdown). */
export async function closeDb() {
  await db.destroy();
}

export default db;
