// Shared database setup for `npm run db:reset`, `npm run seed:demo` and the test
// helper, so a developer's database, every test database and (by following the same
// order in CloudShell, §17.4) production are built identically:
//   db/roles.sql → db/schema.sql → db/seed.sql [→ db/seed-demo.sql]
//
// It talks to Postgres with plain `pg` and a superuser URL (DB_ADMIN_URL). It must not
// import src/config.js: the test helper calls it before the app's configuration is
// allowed to load (DB_NAME has to be set first).
//
// Who uses it:
//   scripts/db-reset.mjs        resetDatabase (db:reset) and runFileOn (seed:demo)
//   scripts/db-migrate.mjs      envValue, loadLocalEnv, migrateChildArgs, DB_DIR, ROOT_DIR
//   scripts/db-init.mjs         readSql, stripPsqlMeta, describeSqlError, lockKey,
//                               OWNER_ROLE, ROOT_DIR (and so it travels in the
//                               CloudShell bundle; it must stay free of other imports)
//   tests/helpers/testDb.js and tests/e2e/helpers/*   a fresh database per test file
//                               or end-to-end run, dropped afterwards (dropDatabase,
//                               listDatabases sweeps the ones a crashed run left)
//
// Safety: only databases named srca or srca_<something> can be dropped or written
// (SAFE_DB_NAME), so a wrong DB_NAME can never reach postgres, a template or another
// project's database on the same server.

import { createHash, createHmac, pbkdf2Sync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DB_DIR = path.join(ROOT_DIR, 'db');

// The schema owner (§5.4). Schema and seed run under this role so table ownership and
// default grants come out exactly as they will in production.
export const OWNER_ROLE = 'srca_owner';

// Names we are willing to drop. Anything else (postgres, template0/1, other projects'
// databases on a shared server) is refused outright.
const SAFE_DB_NAME = /^srca(_[a-z0-9_]{1,50})?$/;

/** Load the repo's .env without overriding variables already set (Node built-in). */
export function loadLocalEnv() {
  const file = path.join(ROOT_DIR, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

/**
 * A variable from the environment, read as src/config.js reads it: empty or blank is
 * unset (`cp .env.example .env` leaves names present but empty), so the default applies.
 * @param {string} name
 * @param {string} [fallback]
 * @returns {string|undefined}
 */
export function envValue(name, fallback = undefined) {
  const v = process.env[name];
  return v === undefined || v.trim() === '' ? fallback : v.trim();
}

/**
 * The command line db-migrate runs (with process.execPath, from ROOT_DIR) to apply one
 * migration file through db-init. --i-mean-it is passed on when db-migrate was given
 * it, because db-init applies the same protected-database rule (house rule 6) itself.
 * Kept here, free of side effects, so a test can check it without running db-migrate
 * itself (tests/api/sweep-scripts.test.js).
 * @param {{host: string, port: string|number, database: string, file: string, argv?: string[]}} opts
 *   file: a name in db/migrations/; argv: db-migrate's own arguments
 * @returns {string[]}
 */
export function migrateChildArgs({ host, port, database, file, argv = [] }) {
  return [
    'scripts/db-init.mjs',
    '--no-tls',
    '--host',
    host,
    '--port',
    String(port),
    '--database',
    database,
    '--migrate',
    `db/migrations/${file}`,
    ...(argv.includes('--i-mean-it') ? ['--i-mean-it'] : []),
  ];
}

/**
 * 64-bit advisory-lock key from a name, as a string pg can cast to bigint. Hashing a
 * readable name (first 8 bytes of its SHA-256) keeps keys stable across runs and
 * machines without a registry of numbers. Returned as text because a JavaScript number
 * cannot hold every 64-bit value exactly.
 */
export function lockKey(name) {
  return createHash('sha256').update(name).digest().readBigInt64BE(0).toString();
}

// Roles are cluster-wide. Parallel test files all run roles.sql and ALTER ROLE at
// once, and concurrent CREATE ROLE/GRANT on the same role fail with "tuple
// concurrently updated", so cluster-level steps are serialized with an advisory lock.
// Advisory locks are per database, so the lock is always taken in the maintenance DB.
// The lock only orders resets made through this file: db-init on the same server, psql
// or any other tool can change the app role without it, so the password step also
// leaves a password that is already right alone and retries that error
// (setLoginPassword).
const CLUSTER_LOCK = lockKey('srca.dbsetup.cluster');

/**
 * Whether a stored pg_authid.rolpassword accepts `password`: a SCRAM-SHA-256 verifier
 * (RFC 5802/7677, `SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>`, the
 * Postgres default) or a legacy md5 hash. Anything else (no password, another format)
 * is no match. Postgres runs SASLprep on the password first; that leaves ASCII as it is,
 * and for any other password a false "no match" only means the password is set again.
 * @param {string|null} stored pg_authid.rolpassword
 * @param {string} user the role's name (md5 hashes are salted with it)
 * @param {string} password
 * @returns {boolean}
 */
export function storedPasswordMatches(stored, user, password) {
  if (typeof stored !== 'string') return false;
  const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);
  const scram = /^SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):(.+)$/.exec(stored);
  if (scram) {
    const [, iterations, salt, storedKey, serverKey] = scram;
    const salted = pbkdf2Sync(Buffer.from(password, 'utf8'), Buffer.from(salt, 'base64'), Number(iterations), 32, 'sha256');
    const clientKey = createHmac('sha256', salted).update('Client Key').digest();
    return (
      same(createHash('sha256').update(clientKey).digest(), Buffer.from(storedKey, 'base64')) &&
      same(createHmac('sha256', salted).update('Server Key').digest(), Buffer.from(serverKey, 'base64'))
    );
  }
  if (/^md5[0-9a-f]{32}$/.test(stored)) {
    return same(Buffer.from(stored), Buffer.from(`md5${createHash('md5').update(password + user).digest('hex')}`));
  }
  return false;
}

const isTupleRace = (err) => err?.code === 'XX000' && /tuple concurrently updated/.test(err.message ?? '');

/**
 * Give `role` LOGIN and `password`, race-safe. Every test file resets its database with
 * the same DB_PASSWORD, so the usual answer is "already right" and nothing is written:
 * a write that is not needed is a write that can collide. When it must write and
 * another session changed the same role at that moment (db-init, psql: anything outside
 * CLUSTER_LOCK), Postgres fails the statement with "tuple concurrently updated"; the
 * row is read again and the change retried, a few times with a short pause.
 * Reading pg_authid needs a superuser (DB_ADMIN_URL is one); without that right the
 * password is simply set, as before.
 * @param {pg.Client} client
 * @param {string} role
 * @param {string} password
 * @param {{attempts?: number}} [opts]
 * @returns {Promise<boolean>} true when ALTER ROLE ran, false when it was already right
 */
export async function setLoginPassword(client, role, password, { attempts = 5 } = {}) {
  for (let attempt = 1; ; attempt++) {
    const { rows } = await client
      .query('SELECT rolcanlogin, rolpassword FROM pg_authid WHERE rolname = $1', [role])
      .catch(() => ({ rows: [] }));
    if (rows[0]?.rolcanlogin && storedPasswordMatches(rows[0].rolpassword, role, password)) return false;
    try {
      // escapeLiteral doubles quotes and backslashes, so any generated password is safe.
      await client.query(`ALTER ROLE ${client.escapeIdentifier(role)} WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`);
      return true;
    } catch (err) {
      if (attempt >= attempts || !isTupleRace(err)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

/** The admin URL with its database swapped for `database` (same host, user, password). */
function urlFor(adminUrl, database) {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * A connected superuser client: to `database`, or to the URL's own (maintenance)
 * database when none is given. application_name makes these sessions easy to spot in
 * pg_stat_activity. The caller must end() it.
 */
async function connect(adminUrl, database) {
  const client = new pg.Client({
    connectionString: database ? urlFor(adminUrl, database) : adminUrl,
    application_name: 'srca-dbsetup',
  });
  await client.connect();
  return client;
}

/**
 * Read a file from db/, failing with a message that says who owns it, because during
 * phase 1 the SQL files are written in parallel with this script.
 */
export function readSql(file) {
  const full = path.join(DB_DIR, file);
  if (!existsSync(full)) {
    throw new Error(`db/${file} is missing. It is written by the schema engineer; db:reset cannot run without it.`);
  }
  return readFileSync(full, 'utf8');
}

// The SQL files are also run with psql in CloudShell (§17.4), so they may carry psql
// settings such as `\set ON_ERROR_STOP on`. Those are no-ops for us; any other psql
// meta-command (\connect, \i) would change meaning, so it is an error.
// Exported for scripts/db-init.mjs (the production initialiser).
export function stripPsqlMeta(sql, file) {
  return sql
    .split('\n')
    .map((line, i) => {
      if (!/^\s*\\/.test(line)) return line;
      if (/^\s*\\(set|pset|timing|echo|qecho)\b/.test(line)) return '';
      throw new Error(`db/${file}:${i + 1}: psql command "${line.trim()}" is not supported by db:reset`);
    })
    .join('\n');
}

/**
 * Turn a Postgres error into one that names db/<file>:line:col. Postgres reports
 * err.position as a 1-based character offset into the text it was sent; because
 * stripPsqlMeta and sqltx.mjs blank lines rather than delete them, that offset still
 * points at the right line of the file on disk. detail, hint and where are appended.
 * @param {Error & {position?: string, detail?: string, hint?: string, where?: string}} err
 * @param {string} sql the text that was sent
 * @param {string} file e.g. 'schema.sql' or 'migrations/<name>'
 * @returns {Error} a new error, with the original as `cause`
 */
export function describeSqlError(err, sql, file) {
  let where = `db/${file}`;
  if (err.position) {
    const before = sql.slice(0, Number(err.position) - 1);
    const line = before.split('\n').length;
    const col = before.length - before.lastIndexOf('\n');
    where += `:${line}:${col}`;
  }
  const extra = [err.detail, err.hint, err.where].filter(Boolean).join(' | ');
  const wrapped = new Error(`${where}: ${err.message}${extra ? ` (${extra})` : ''}`);
  wrapped.cause = err;
  return wrapped;
}

/**
 * Run one db/ file on an open client. Multiple statements are allowed (simple query
 * protocol), so files run exactly as written.
 * @param {pg.Client} client
 * @param {string} file e.g. 'schema.sql'
 * @param {{asRole?: string}} [opts] run under SET ROLE so objects are owned by that role
 */
export async function runSqlFile(client, file, { asRole } = {}) {
  const sql = stripPsqlMeta(readSql(file), file);
  // Unlike db-init, the file's own BEGIN/COMMIT are kept: each file is its own
  // transaction here, so a failure rolls back that file only, and db:reset simply
  // drops the half-built database on the next run.
  if (asRole) await client.query(`SET ROLE ${client.escapeIdentifier(asRole)}`);
  try {
    await client.query(sql);
  } catch (err) {
    throw describeSqlError(err, sql, file);
  } finally {
    if (asRole) await client.query('RESET ROLE').catch(() => {});
  }
}

/** Throw unless dbName matches SAFE_DB_NAME (see the header). Called before any DROP or write. */
function assertSafeName(dbName) {
  if (!SAFE_DB_NAME.test(dbName)) {
    throw new Error(`Refusing to touch database "${dbName}": names must look like srca or srca_<something>.`);
  }
}

/** Whether a cluster-wide role exists (pg_roles is visible from every database). */
async function roleExists(client, role) {
  const { rows } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
  return rows.length > 0;
}

/**
 * Drop (terminating its connections) and recreate a database, then build it:
 * roles.sql (cluster-wide, idempotent), the app role's password (set only when it is
 * not already DB_PASSWORD; setLoginPassword), then schema.sql and seed.sql as srca_owner.
 *
 * @param {object} o
 * @param {string} o.adminUrl     superuser URL (DB_ADMIN_URL)
 * @param {string} o.dbName       database to (re)create
 * @param {string} o.appUser      the app's login role (DB_USERNAME, srca_app)
 * @param {string} o.appPassword  password to set on appUser (DB_PASSWORD)
 * @param {string[]} [o.files]    files to run after roles.sql, default schema + seed
 * @param {(msg: string) => void} [o.log]
 */
export async function resetDatabase({ adminUrl, dbName, appUser, appPassword, files = ['schema.sql', 'seed.sql'], log = () => {} }) {
  if (!adminUrl) throw new Error('DB_ADMIN_URL is not set (see .env.example, "local scripts only").');
  if (!appPassword) throw new Error('DB_PASSWORD is not set; the app role needs a password to log in.');
  assertSafeName(dbName);
  // Fail before dropping anything if a file is missing.
  for (const f of ['roles.sql', ...files]) readSql(f);

  const maint = await connect(adminUrl);
  let target;
  try {
    await maint.query('SELECT pg_advisory_lock($1::bigint)', [CLUSTER_LOCK]);
    try {
      log(`Dropping and recreating database ${dbName}`);
      // WITH (FORCE) (Postgres 13+) terminates other sessions, e.g. a dev server left running.
      await maint.query(`DROP DATABASE IF EXISTS ${maint.escapeIdentifier(dbName)} WITH (FORCE)`);
      await maint.query(`CREATE DATABASE ${maint.escapeIdentifier(dbName)}`);

      target = await connect(adminUrl, dbName);
      log('Running db/roles.sql');
      // Run inside the new database: roles are global, but any default privileges or
      // schema grants roles.sql declares are per database.
      await runSqlFile(target, 'roles.sql');

      if (!(await roleExists(target, appUser))) {
        throw new Error(`db/roles.sql did not create the app role "${appUser}" (DB_USERNAME).`);
      }
      if (!(await setLoginPassword(target, appUser, appPassword))) log(`${appUser} already has this password; left as it is`);
      if (await roleExists(target, OWNER_ROLE)) {
        // From Postgres 15 only the database owner may create objects in `public`, so the
        // owner role must own the database for schema.sql to run under it.
        await target.query(`ALTER DATABASE ${target.escapeIdentifier(dbName)} OWNER TO ${OWNER_ROLE}`);
      }
    } finally {
      await maint.query('SELECT pg_advisory_unlock($1::bigint)', [CLUSTER_LOCK]).catch(() => {});
    }

    // The cluster lock is released before schema.sql runs: building tables inside one
    // database cannot clash with another test file building its own, so parallel test
    // files only queue for the short role steps above.
    const asRole = (await roleExists(target, OWNER_ROLE)) ? OWNER_ROLE : undefined;
    if (!asRole) log(`Warning: role ${OWNER_ROLE} not found; running schema as the superuser`);
    for (const f of files) {
      log(`Running db/${f}${asRole ? ` as ${asRole}` : ''}`);
      await runSqlFile(target, f, { asRole });
    }
  } finally {
    await target?.end().catch(() => {});
    await maint.end().catch(() => {});
  }
}

/**
 * Run one more file (e.g. seed-demo.sql) against an existing database as srca_owner.
 * Used by `npm run seed:demo` and by test helpers that want the demo rows.
 * @param {object} o
 * @param {string} o.adminUrl       superuser URL (DB_ADMIN_URL)
 * @param {string} o.dbName         an existing srca / srca_<name> database
 * @param {string} o.file           a file in db/
 * @param {(msg: string) => void} [o.log]
 * @param {boolean} [o.allowRealData]  --i-mean-it: load seed-demo.sql even when the
 *   database holds real projects
 * @throws {Error} when seed-demo.sql meets a real project without allowRealData
 *   (nothing is changed), or when the file fails
 */
export async function runFileOn({ adminUrl, dbName, file, log = () => {}, allowRealData = false }) {
  if (!adminUrl) throw new Error('DB_ADMIN_URL is not set (see .env.example, "local scripts only").');
  assertSafeName(dbName);
  readSql(file);
  const client = await connect(adminUrl, dbName);
  try {
    // The same real-project guard as db-init's (examples-requests 7): the whole demo seed
    // publishes example text on real indicators (phase 9), so it is never loaded into a
    // database holding real projects unless the person says so (--i-mean-it).
    if (file === 'seed-demo.sql' && !allowRealData) {
      // A database without a projects table yet counts as holding none; the seed itself
      // then fails with Postgres's own message.
      const { rows } = await client.query('select count(*)::int as n from projects where not is_example').catch(() => ({ rows: [{ n: 0 }] }));
      if (rows[0].n > 0) {
        throw new Error(
          `"${dbName}" holds ${rows[0].n} real project(s), so db/seed-demo.sql is not loaded (its phase 9 publishes example text on real indicators). ` +
            'Load only phase 10: node scripts/db-init.mjs --seed-demo-only --phase 10. Nothing was changed.',
        );
      }
    }
    const asRole = (await roleExists(client, OWNER_ROLE)) ? OWNER_ROLE : undefined;
    log(`Running db/${file} on ${dbName}${asRole ? ` as ${asRole}` : ''}`);
    await runSqlFile(client, file, { asRole });
  } finally {
    await client.end().catch(() => {});
  }
}

/** Drop a database, terminating its connections. Missing databases are ignored. */
export async function dropDatabase({ adminUrl, dbName }) {
  assertSafeName(dbName);
  const maint = await connect(adminUrl);
  try {
    await maint.query(`DROP DATABASE IF EXISTS ${maint.escapeIdentifier(dbName)} WITH (FORCE)`);
  } finally {
    await maint.end().catch(() => {});
  }
}

/** Names of databases starting with a prefix (used to sweep abandoned test databases). */
export async function listDatabases({ adminUrl, prefix }) {
  const maint = await connect(adminUrl);
  try {
    const { rows } = await maint.query('SELECT datname FROM pg_database WHERE starts_with(datname, $1)', [prefix]);
    return rows.map((r) => r.datname);
  } finally {
    await maint.end().catch(() => {});
  }
}
