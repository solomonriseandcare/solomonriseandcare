#!/usr/bin/env node
// Production database initialiser (§17.4). A person runs it once from an AWS CloudShell
// VPC environment, after unzipping dist/srca-db-init.zip (npm run bundle:db). The
// exact steps, and why it works this way, are in infra/DB_INIT.md.
//
//   node scripts/db-init.mjs --check               connect and report; changes nothing
//   node scripts/db-init.mjs                       roles.sql → schema.sql → seed.sql
//   node scripts/db-init.mjs --seed-demo           the same, then seed-demo.sql
//   node scripts/db-init.mjs --seed-demo-only      add seed-demo.sql to a built database
//   node scripts/db-init.mjs --seed-demo-only --phase 10
//                                                  add only one phase of seed-demo.sql
//   node scripts/db-init.mjs --sync-app-password   set srca_app's password from its secret
//   node scripts/db-init.mjs --migrate db/migrations/<file>.sql
//                                                  change a live database in place, once
//
// What it guarantees:
//   * TLS to RDS, verified against certs/rds-global-bundle.pem (rejectUnauthorized).
//   * It refuses to build a database that already has tables, so it can never run the
//     schema twice or touch live data. A refused run changes nothing (exit code 2).
//   * Everything runs in ONE transaction: roles.sql, srca_app's password, schema.sql,
//     seed.sql (and seed-demo.sql). Each file's own BEGIN/COMMIT is blanked out
//     (scripts/lib/sqltx.mjs). If anything fails, Postgres rolls all of it back,
//     including the roles, and the run can simply be repeated.
//   * Files run the way scripts/lib/dbsetup.mjs runs them locally: roles.sql as the
//     connecting user (here the RDS master), schema and seeds under SET ROLE srca_owner,
//     so srca_owner owns every object. The RDS master is not a superuser; roles.sql
//     grants it membership in srca_owner (INHERIT, SET), which is what lets it SET ROLE.
//   * --seed-demo-only --phase N runs only the text between seed-demo.sql's "BEGIN phase
//     N" and "END phase N" banners, in its own transaction (final polish R39). It is the
//     only way to add example rows to a database with real content: the whole file also
//     runs phase 9, which publishes example text on real indicators, so on a database
//     that holds any project that is not an example, --seed-demo-only refuses (exit code
//     2) unless --phase names a phase proven safe there (only 10). Production adds the
//     example projects with --phase 10.
//   * --migrate applies one file from db/migrations/ to an initialised database, in one
//     transaction under SET ROLE srca_owner, and records its name and SHA-256 in
//     schema_migrations (created on first use). A file already recorded there is
//     refused (exit code 2), so the same migration can never run twice. It waits at
//     most 5 s for any lock (lock_timeout, unless the file sets its own), and prints the
//     file's notices and warnings.
//   * Secrets are never printed, logged or sent in plain text. They come from Secrets
//     Manager through the AWS CLI (read into memory), or from environment variables,
//     or from a prompt that does not echo. srca_app's password is sent to Postgres as a
//     SCRAM-SHA-256 verifier computed here, so the plain password cannot end up in the
//     server's statement log or pg_stat_statements.
//
// Settings (flag, else environment variable):
//   --host DB_HOST (required)   --port DB_PORT (5432)   --database DB_NAME (srca)
//   --master-secret SRCA_MASTER_SECRET_ID   RDS-managed master secret (ARN or name), or
//       SRCA_MASTER_USER + SRCA_MASTER_PASSWORD, or a prompt
//   --app-secret SRCA_APP_SECRET_ID         srca/prod/db-app, or SRCA_APP_PASSWORD, or a prompt
//   --no-tls   local testing only; refused unless the host is localhost
//
// It needs Node 20+ and the pg package beside it (the bundle carries it), nothing else.
//
// Who runs it: always a person, never the app. In production it runs from the CloudShell
// bundle (scripts/cloudshell-bundle.mjs writes dist/srca-db-init.zip). On a developer's
// machine scripts/db-migrate.mjs runs its --migrate mode once per pending file (with
// --no-tls against localhost), and the guard and migration tests in tests/api/ run it
// against throwaway databases.
//
// What it touches: the cluster's roles (srca_owner, srca_app, srca_readonly, created by
// db/roles.sql); every object in schema public (built by db/schema.sql, filled by
// db/seed.sql and, when asked, db/seed-demo.sql); and schema_migrations (--migrate
// only). It reads pg_roles, pg_class and pg_stat_ssl for its checks. The only app row it
// looks at itself is projects.is_example, to count real projects before demo data.
//
// Exit codes: 0 done; 1 failed (the message says whether anything was committed);
// 2 refused (the database was checked and nothing was changed).

import { execFile } from 'node:child_process';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { OWNER_ROLE, ROOT_DIR, describeSqlError, lockKey, readSql, stripPsqlMeta } from './lib/dbsetup.mjs';
import { withoutOwnTransaction } from './lib/sqltx.mjs';

const APP_ROLE = 'srca_app';
const CA_FILE = path.join(ROOT_DIR, 'certs', 'rds-global-bundle.pem');
const SAFE_DB_NAME = /^srca(_[a-z0-9_]{1,50})?$/; // same rule as dbsetup.mjs
// Local databases holding someone's real content (final polish house rule 6): every mode
// that writes is refused on them unless --i-mean-it is given. --check only reads.
const PROTECTED_DATABASES = new Set(['srca_redesign_dev']);
// The only hosts --no-tls may be used with: a plain-text connection is acceptable on the
// same machine, never across a network.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);
// One advisory lock shared by every writing mode, taken inside its transaction
// (withTransaction below), so two runs at once queue instead of both seeing an empty
// database or both applying the same migration.
const INIT_LOCK = lockKey('srca.db-init');
const EXIT_REFUSED = 2;

const HELP = `Usage: node scripts/db-init.mjs [mode] [options]

Modes (default: initialise an empty database with roles.sql, schema.sql, seed.sql):
  --check               connect, report what is there, change nothing
  --seed-demo           initialise, then also load db/seed-demo.sql (example data)
  --seed-demo-only      load db/seed-demo.sql into an already initialised database;
                        on a database with real projects only --phase 10 is allowed
  --sync-app-password   set srca_app's password from its secret (after a rotation)
  --migrate <file>      apply one db/migrations/*.sql file to an initialised database,
                        once: it is recorded in schema_migrations and never run again

Options (each falls back to the environment variable shown):
  --phase <n>              with --seed-demo-only: load only that phase of seed-demo.sql
                           (its "BEGIN phase n" ... "END phase n" section), e.g. 10
  --host <name>            RDS endpoint                         DB_HOST
  --port <n>               default 5432                         DB_PORT
  --database <name>        default srca                         DB_NAME
  --master-secret <id>     master user secret (ARN or name)     SRCA_MASTER_SECRET_ID
  --app-secret <id>        srca_app secret, srca/prod/db-app    SRCA_APP_SECRET_ID
  --no-tls                 only for a database on localhost
  --i-mean-it              allow a write to a protected local database (srca_redesign_dev)
Without a secret id, the passwords come from SRCA_MASTER_USER/SRCA_MASTER_PASSWORD and
SRCA_APP_PASSWORD, or from a prompt that does not echo. See infra/DB_INIT.md.
`;

// A deliberate refusal: the run looked at the database, decided it must not change it,
// and changed nothing. The bottom of the file turns it into exit code 2 and a
// "Refused:" message, so a person (or a script) can tell it apart from a failure.
class Refused extends Error {}

// How far the run got, so a failure is reported truthfully: before connecting nothing
// was touched; after a commit, a later failure (the srca_app sign-in check) must not be
// reported as "nothing was changed".
let stage = 'setup'; // 'setup' | 'connected' | 'committed'

const say = (msg = '') => console.log(msg);
const step = (msg) => console.log(`  ${msg}`);

// ---------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------

/**
 * Turn the command line and environment into one settings object, refusing anything
 * unsafe before a connection is opened: two modes at once, --phase without
 * --seed-demo-only, a database name outside srca / srca_<name>, a protected local
 * database without --i-mean-it, and --no-tls to anything but this machine.
 * @param {string[]} argv the arguments after `node scripts/db-init.mjs`
 * @returns {{help: true} | {mode: 'init'|'check'|'seed-demo-only'|'sync-app-password'|'migrate',
 *   migration?: {name: string, path: string}, seedDemo: boolean, seedPhase?: number, host: string,
 *   port: number, database: string, tls: boolean, masterSecretId?: string, appSecretId?: string}}
 * @throws {Error} with a plain message for every bad combination (exit code 1)
 */
function readSettings(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      host: { type: 'string' },
      port: { type: 'string' },
      database: { type: 'string' },
      'master-secret': { type: 'string' },
      'app-secret': { type: 'string' },
      check: { type: 'boolean' },
      'seed-demo': { type: 'boolean' },
      'seed-demo-only': { type: 'boolean' },
      phase: { type: 'string' },
      'sync-app-password': { type: 'boolean' },
      migrate: { type: 'string' },
      'no-tls': { type: 'boolean' },
      'i-mean-it': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return { help: true };

  // Empty counts as unset, the same rule as envValue in lib/dbsetup.mjs and src/config.js.
  // No .env file is read here: in CloudShell the settings come from flags or `export`.
  const env = (name) => {
    const v = process.env[name];
    return v === undefined || v.trim() === '' ? undefined : v.trim();
  };
  // --seed-demo is not a mode of its own: it adds seed-demo.sql to a full initialisation.
  const modes = ['check', 'seed-demo-only', 'sync-app-password', 'migrate'].filter((m) => values[m] !== undefined);
  if (modes.length > 1) throw new Error(`Choose one mode, not ${modes.map((m) => `--${m}`).join(' and ')}.`);
  if (values['seed-demo'] && modes.length) throw new Error('--seed-demo only goes with a full initialisation.');
  const mode = modes[0] ?? 'init';
  if (values.phase !== undefined) {
    if (mode !== 'seed-demo-only') throw new Error('--phase only goes with --seed-demo-only.');
    if (!/^[1-9][0-9]{0,2}$/.test(values.phase)) throw new Error(`--phase needs a phase number of db/seed-demo.sql, e.g. --phase 10 (got "${values.phase}").`);
  }

  const host = values.host ?? env('DB_HOST');
  if (!host) throw new Error('Set DB_HOST (or --host) to the RDS endpoint. infra/DB_INIT.md step 2 shows how to find it.');
  const port = Number(values.port ?? env('DB_PORT') ?? 5432);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DB_PORT must be a port number.');
  const database = values.database ?? env('DB_NAME') ?? 'srca';
  if (!SAFE_DB_NAME.test(database)) {
    throw new Error(`Refusing database "${database}": the name must be srca or srca_<something>.`);
  }
  if (PROTECTED_DATABASES.has(database) && mode !== 'check' && !values['i-mean-it']) {
    throw new Error(`Refusing to change "${database}": it holds real content. Use your own database, or add --i-mean-it if you really mean to change this one.`);
  }
  const tls = !values['no-tls'];
  if (!tls && !LOOPBACK.has(host)) throw new Error('--no-tls is only allowed for a database on localhost.');

  return {
    mode,
    migration: mode === 'migrate' ? resolveMigration(values.migrate) : undefined,
    seedDemo: Boolean(values['seed-demo']),
    seedPhase: values.phase === undefined ? undefined : Number(values.phase),
    host,
    port,
    database,
    tls,
    masterSecretId: values['master-secret'] ?? env('SRCA_MASTER_SECRET_ID'),
    appSecretId: values['app-secret'] ?? env('SRCA_APP_SECRET_ID'),
  };
}

// A migration is a file in db/migrations/ named <date>-<words>.sql. Only files there are
// accepted, so what runs is what the repository (and the bundle) carries, and its name
// is a stable key for schema_migrations. Error positions then read db/migrations/<name>.
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'db', 'migrations');
const MIGRATION_NAME = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.sql$/;

/**
 * Find the --migrate file: the path as given, else the same name in db/migrations/.
 * The real directory must be db/migrations/ itself (realpathSync, so a symlink or a
 * "../" path cannot smuggle in another file), and the name must follow the date-words
 * pattern, because the name is the key schema_migrations records.
 * @param {string|undefined} arg the --migrate value
 * @returns {{name: string, path: string}}
 */
function resolveMigration(arg) {
  if (!arg) throw new Error('--migrate needs a file, e.g. --migrate db/migrations/2026-12-01-after-4af5c83.sql');
  let file = path.resolve(arg);
  if (!existsSync(file)) file = path.join(MIGRATIONS_DIR, path.basename(arg));
  if (!existsSync(file)) throw new Error(`Migration file ${arg} not found (looked in ${path.relative(process.cwd(), MIGRATIONS_DIR) || '.'} too).`);
  const name = path.basename(file);
  if (!existsSync(MIGRATIONS_DIR) || path.dirname(realpathSync(file)) !== realpathSync(MIGRATIONS_DIR)) {
    throw new Error(`${arg} is not in db/migrations/. Only migration files from the repository can be applied.`);
  }
  if (!MIGRATION_NAME.test(name)) throw new Error(`Migration file names look like 2026-12-01-what-it-does.sql, not ${name}.`);
  return { name, path: file };
}

// ---------------------------------------------------------------------------------------
// Secrets. Nothing in this section may print a secret value, including in errors.
// ---------------------------------------------------------------------------------------

/** Parse {"username": ..., "password": ...} without ever quoting the input in an error. */
function parseCredentials(text, label) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    // JSON.parse's own message can include part of the input, i.e. the secret.
    throw new Error(`The ${label} secret is not JSON of the form {"username": "...", "password": "..."}.`);
  }
  const ok = (v) => typeof v === 'string' && v.length > 0;
  if (!ok(obj?.username) || !ok(obj?.password)) {
    throw new Error(`The ${label} secret needs non-empty "username" and "password" keys.`);
  }
  return { user: obj.username, password: obj.password };
}

/**
 * Read a secret with the AWS CLI (preinstalled in CloudShell) into memory. Its output
 * goes to a pipe, never to the terminal. In a CloudShell VPC environment this works
 * only while the Secrets Manager endpoint of infra/db-init-endpoints.yaml exists, and
 * AWS_ENDPOINT_URL_SECRETS_MANAGER names it (the endpoint has private DNS off, so it
 * does not capture the rest of the VPC's Secrets Manager traffic).
 */
function fetchSecret(secretId, label) {
  const args = [
    'secretsmanager', 'get-secret-value',
    '--secret-id', secretId,
    '--query', 'SecretString',
    '--output', 'text',
    '--cli-connect-timeout', '10',
    '--cli-read-timeout', '20',
  ];
  // The CLI reads this variable itself from version 2.13; passing it as a flag as well
  // covers older versions.
  const endpoint = process.env.AWS_ENDPOINT_URL_SECRETS_MANAGER;
  if (endpoint) args.push('--endpoint-url', endpoint);
  // No pager, and fail fast instead of retrying for minutes when there is no endpoint.
  const env = { ...process.env, AWS_PAGER: '', AWS_MAX_ATTEMPTS: '2' };
  return new Promise((resolve, reject) => {
    execFile('aws', args, { env, timeout: 90_000, maxBuffer: 256 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        if (err.code === 'ENOENT') {
          reject(new Error('The AWS CLI ("aws") is not installed here. Use CloudShell, or set the passwords another way (infra/DB_INIT.md).'));
          return;
        }
        // stderr carries the CLI's error (AccessDenied, ResourceNotFound, a timeout), never the value.
        const why = err.killed ? 'timed out' : (stderr || '').trim().split('\n').filter(Boolean).pop() || `exit code ${err.code}`;
        reject(
          new Error(
            `Could not read the ${label} secret "${secretId}" from Secrets Manager: ${why}\n` +
              '  In a CloudShell VPC environment this needs the srca-prod-dbinit-endpoints stack (infra/DB_INIT.md, step 3).',
          ),
        );
        return;
      }
      try {
        resolve(parseCredentials(stdout.trim(), label));
      } catch (e) {
        reject(e);
      }
    });
  });
}

/** Read one line from the terminal without echoing it. */
function promptHidden(question) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    return Promise.reject(new Error(`${question.trim()} No terminal to prompt on; use a secret id or the environment variables.`));
  }
  stdout.write(question);
  return new Promise((resolve, reject) => {
    let value = '';
    const done = (fn) => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      fn();
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          // Drop terminal escape sequences: bracketed-paste markers that some terminals
          // wrap around pasted text, and arrow keys. A password never contains ESC.
          const clean = value.replace(/\x1b\[[0-9;]*[A-Za-z~]/g, '');
          done(() => resolve(clean));
          return;
        }
        if (ch === '\u0003' || ch === '\u0004') {
          done(() => reject(new Error('Cancelled.')));
          return;
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.on('data', onData);
    stdin.resume();
  });
}

/** Read one line that may be shown (the master user's name, which is not a secret). */
async function promptVisible(question) {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** Take a value from the environment and remove it, so child processes never inherit it. */
function takeEnv(name) {
  const v = process.env[name];
  delete process.env[name];
  return v === undefined || v === '' ? undefined : v;
}

/**
 * The RDS master user's name and password, from the first source that is set: the
 * Secrets Manager secret (--master-secret), then SRCA_MASTER_USER/SRCA_MASTER_PASSWORD
 * (how db-migrate.mjs passes a local superuser), then a prompt. Both variables are
 * removed from the environment either way, so no child process inherits them.
 * @returns {Promise<{user: string, password: string}>}
 */
async function masterCredentials(s) {
  const envUser = takeEnv('SRCA_MASTER_USER');
  const envPassword = takeEnv('SRCA_MASTER_PASSWORD');
  if (s.masterSecretId) {
    step(`Reading the master user's secret from Secrets Manager (${s.masterSecretId})`);
    if (process.env.AWS_ENDPOINT_URL_SECRETS_MANAGER) step(`  through ${process.env.AWS_ENDPOINT_URL_SECRETS_MANAGER}`);
    return fetchSecret(s.masterSecretId, 'master user');
  }
  if (envPassword) {
    if (!envUser) throw new Error('SRCA_MASTER_PASSWORD is set but SRCA_MASTER_USER is not.');
    step('Using the master user from SRCA_MASTER_USER / SRCA_MASTER_PASSWORD');
    return { user: envUser, password: envPassword };
  }
  const user = envUser || (await promptVisible('RDS master user name: '));
  const password = await promptHidden(`Password for ${user} (not shown): `);
  if (!user || !password) throw new Error('The master user name and password are both required.');
  return { user, password };
}

/** Printable ASCII only: then SASLprep leaves it unchanged, and it survives any shell or JSON. */
function checkAppPassword(password) {
  if (password.length < 16) throw new Error("srca_app's password must be at least 16 characters.");
  if (!/^[\x21-\x7e]+$/.test(password)) {
    throw new Error("srca_app's password must be printable ASCII without spaces (as get-random-password makes).");
  }
}

/**
 * srca_app's password, which this run sets on the role (init, --sync-app-password) or
 * signs in with (--check with --app-secret). It must be the one stored in
 * srca/prod/db-app, because that secret is what Beanstalk hands the app as DB_PASSWORD:
 * a typed password is asked for twice so a typo cannot lock the app out.
 * @returns {Promise<{user: 'srca_app', password: string}>}
 */
async function appCredentials(s) {
  const envPassword = takeEnv('SRCA_APP_PASSWORD');
  let creds;
  if (s.appSecretId) {
    step(`Reading ${APP_ROLE}'s secret from Secrets Manager (${s.appSecretId})`);
    creds = await fetchSecret(s.appSecretId, APP_ROLE);
  } else if (envPassword) {
    step(`Using ${APP_ROLE}'s password from SRCA_APP_PASSWORD`);
    creds = { user: APP_ROLE, password: envPassword };
  } else {
    const a = await promptHidden(`Password for ${APP_ROLE}, exactly as stored in srca/prod/db-app (not shown): `);
    const b = await promptHidden('Same password again: ');
    if (a !== b) throw new Error('The two passwords differ. Nothing was changed.');
    creds = { user: APP_ROLE, password: a };
  }
  if (creds.user !== APP_ROLE) {
    // The app logs in as the secret's "username" (Beanstalk maps it to DB_USERNAME), and
    // db/roles.sql creates srca_app, so anything else would leave the app locked out.
    throw new Error(`The app secret's username is "${creds.user}", but it must be "${APP_ROLE}". Fix the secret first.`);
  }
  checkAppPassword(creds.password);
  return creds;
}

/**
 * The SCRAM-SHA-256 verifier Postgres stores for a password (RFC 5802/7677, the format
 * of pg_authid.rolpassword). ALTER ROLE ... PASSWORD accepts it as-is, which is what
 * psql's \password does, so the plain password never reaches the server.
 */
export function scramSha256Verifier(password, iterations = 4096) {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

// ---------------------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------------------

/** pg's `ssl` option: off only for --no-tls (localhost), otherwise verified TLS. */
function sslConfig(s) {
  if (!s.tls) return false;
  if (!existsSync(CA_FILE)) {
    throw new Error('certs/rds-global-bundle.pem is missing from the bundle; rebuild it with npm run bundle:db.');
  }
  // Verify the server certificate and host name against Amazon's RDS CAs only.
  return { ca: readFileSync(CA_FILE, 'utf8'), rejectUnauthorized: true };
}

/**
 * Wrap a connection failure with a hint for the usual CloudShell causes (wrong host,
 * wrong network, wrong password, a certificate that does not match). The message names
 * the user but never the password.
 */
function explainConnectError(err, s, who) {
  const m = err.message || String(err);
  let hint = '';
  if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN') {
    hint = 'The host name does not resolve. Check DB_HOST, and that this shell is the VPC environment.';
  } else if (/timeout|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH/i.test(`${err.code} ${m}`)) {
    hint = 'No connection. The VPC environment must be in a private subnet of srca-prod-vpc with srca-prod-cloudshell-sg, and the instance must be available.';
  } else if (err.code === '28P01') {
    hint = `Wrong password for ${who}.`;
  } else if (/certificate|self.signed|issuer/i.test(m)) {
    hint = 'TLS verification failed: DB_HOST must be the RDS endpoint name (not an IP address), and certs/rds-global-bundle.pem must be the current RDS bundle.';
  } else if (/does not support SSL/i.test(m)) {
    hint = 'This server has TLS off. RDS always has it on; --no-tls is for localhost only.';
  }
  const e = new Error(`Could not connect to ${s.database} on ${s.host}:${s.port} as ${who}: ${m}${hint ? `\n  ${hint}` : ''}`);
  e.cause = err;
  return e;
}

/** One pg client for `creds` (the master user, or srca_app for the sign-in check). */
async function connect(s, creds) {
  const client = new pg.Client({
    host: s.host,
    port: s.port,
    database: s.database,
    user: creds.user,
    password: creds.password,
    ssl: sslConfig(s),
    application_name: 'srca-db-init',
    connectionTimeoutMillis: 15_000,
    keepAlive: true,
  });
  try {
    await client.connect();
  } catch (err) {
    await client.end().catch(() => {});
    throw explainConnectError(err, s, creds.user);
  }
  return client;
}

/**
 * Who we are connected as and how: the user, the server version (16+ is required), whether
 * the user is a superuser (an RDS master is not), and the TLS version, or null when the
 * connection is not encrypted.
 */
async function describeSession(client) {
  const { rows } = await client.query(
    `select current_user as "user",
            current_setting('server_version') as version,
            current_setting('server_version_num')::int as version_num,
            (select rolsuper from pg_roles where rolname = current_user) as superuser,
            (select s.version from pg_stat_ssl s where s.pid = pg_backend_pid() and s.ssl) as tls`,
  );
  return rows[0];
}

/** Tables, views and sequences already in schema public (pg_catalog is readable by all). */
async function existingRelations(client) {
  const { rows } = await client.query(
    `select c.relname
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
      order by c.relname`,
  );
  return rows.map((r) => r.relname);
}

/** Whether a cluster-wide role exists (pg_roles is readable by every user, the master included). */
async function roleExists(client, role) {
  const { rows } = await client.query('select 1 from pg_roles where rolname = $1', [role]);
  return rows.length > 0;
}

/** Read every file and blank its own BEGIN/COMMIT before anything touches the database. */
function prepareFiles(files) {
  return files.map((file) => ({ file, sql: withoutOwnTransaction(stripPsqlMeta(readSql(file), file), file).sql }));
}

/**
 * Send one prepared file as a single multi-statement query, inside the caller's open
 * transaction. With asRole it runs under SET ROLE, so every object it creates is owned
 * by that role (srca_owner) rather than by the master user. A Postgres error is
 * rewritten to name db/<file>:line:col (describeSqlError).
 */
async function runPrepared(client, { file, sql }, asRole) {
  step(`Running db/${file}${asRole ? ` as ${asRole}` : ''}`);
  if (asRole) await client.query(`set role ${client.escapeIdentifier(asRole)}`);
  try {
    await client.query(sql);
  } catch (err) {
    throw describeSqlError(err, sql, file);
  }
  // A failed file aborts the transaction, so this only runs after success. It also
  // ends schema.sql's own SET LOCAL ROLE (a later SET wins over SET LOCAL).
  if (asRole) await client.query('reset role');
}

/**
 * Give srca_app LOGIN and its password, sent as a SCRAM verifier so the plain text never
 * reaches the server. Runs inside the caller's transaction: if a later file fails, the
 * password change is rolled back with everything else.
 */
async function setAppPassword(client, password) {
  if (!(await roleExists(client, APP_ROLE))) throw new Error(`Role ${APP_ROLE} does not exist; was db/roles.sql run?`);
  step(`Setting ${APP_ROLE}'s password (sent as a SCRAM-SHA-256 verifier, never in plain text)`);
  await client.query(
    `alter role ${client.escapeIdentifier(APP_ROLE)} with login password ${client.escapeLiteral(scramSha256Verifier(password))}`,
  );
}

/**
 * After the commit, sign in as srca_app on a new connection, exactly as the app will:
 * proves the stored password matches the secret, that TLS works for it, that it can read
 * a table (roles, from seed.sql), and that it cannot create objects in the database
 * (§5.4: the app role only reads and writes data; schema changes go through srca_owner).
 * @throws {Error} if any of that fails; main() then reports that the earlier changes
 *   were committed
 */
async function verifyAppLogin(s, appCreds) {
  step(`Checking that ${APP_ROLE} can sign in with the password from its secret`);
  const app = await connect(s, appCreds);
  try {
    const { rows } = await app.query(
      `select current_user as "user",
              (select count(*)::int from roles) as roles,
              has_database_privilege(current_database(), 'CREATE') as can_create,
              (select s.version from pg_stat_ssl s where s.pid = pg_backend_pid() and s.ssl) as tls`,
    );
    const r = rows[0];
    if (r.can_create) throw new Error(`${APP_ROLE} can create schemas in the database; it should not (§5.4).`);
    step(`  ok: signed in as ${r.user}${r.tls ? ` over ${r.tls}` : ' without TLS'}, read ${r.roles} rows from roles, no CREATE right`);
  } finally {
    await app.end().catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------------------

/**
 * Run fn inside BEGIN ... COMMIT holding INIT_LOCK. Any throw (a Refused included) rolls
 * everything back, roles and passwords too, because in Postgres CREATE ROLE and ALTER
 * ROLE are transactional. `stage` becomes 'committed' only after COMMIT succeeds.
 */
async function withTransaction(client, fn) {
  await client.query('begin');
  try {
    // Two people running this at once would otherwise both see an empty database.
    await client.query('select pg_advisory_xact_lock($1::bigint)', [INIT_LOCK]);
    const result = await fn();
    step('Committing');
    await client.query('commit');
    stage = 'committed';
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  }
}

/**
 * The default mode: build an empty database. Order matters: roles.sql first (as the
 * master user, because it creates the roles), then srca_app's password, then schema.sql,
 * seed.sql and optionally seed-demo.sql under SET ROLE srca_owner, then an ownership
 * check. Every file is read and its BEGIN/COMMIT blanked before the transaction starts,
 * so a missing or malformed file fails before anything is sent.
 * @throws {Refused} when public already holds any table, view or sequence
 */
async function runInit(client, s, appCreds) {
  const files = ['schema.sql', 'seed.sql', ...(s.seedDemo ? ['seed-demo.sql'] : [])];
  const roles = prepareFiles(['roles.sql'])[0];
  const prepared = prepareFiles(files);

  await withTransaction(client, async () => {
    const existing = await existingRelations(client);
    if (existing.length) {
      const sample = existing.slice(0, 5).join(', ');
      throw new Refused(
        `The database "${s.database}" already has ${existing.length} tables or views (${sample}${existing.length > 5 ? ', ...' : ''}).\n` +
          '  It looks initialised, so nothing was run and nothing was changed.\n' +
          '  To add demo data use --seed-demo-only --phase <n> (the whole file only on a database without real projects);\n' +
          '  after rotating srca/prod/db-app use --sync-app-password.',
      );
    }
    step('The database is empty');

    await runPrepared(client, roles);
    await setAppPassword(client, appCreds.password);

    // roles.sql grants the connecting user membership in srca_owner WITH SET. Checking it
    // here turns a missing grant into one clear sentence instead of a "permission
    // denied" half-way through schema.sql.
    const { rows } = await client.query(`select pg_has_role(current_user, $1, 'SET') as can_set`, [OWNER_ROLE]);
    if (!rows[0].can_set) throw new Error(`${s.masterUser} cannot SET ROLE ${OWNER_ROLE}; db/roles.sql should have granted it.`);

    for (const f of prepared) await runPrepared(client, f, OWNER_ROLE);

    await checkOwnership(client, s);
  });
}

/** After the files: back to the master user, and srca_owner owns everything in public. */
async function checkOwnership(client, s) {
  const who = await client.query('select current_user as u');
  if (who.rows[0].u !== s.masterUser) throw new Error(`Still running as ${who.rows[0].u} after the files; expected ${s.masterUser}.`);

  const { rows: own } = await client.query(
    `select count(*)::int as total,
            count(*) filter (where c.relowner <> $1::regrole)::int as other
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')`,
    [OWNER_ROLE],
  );
  if (own[0].other > 0) throw new Error(`${own[0].other} objects in public are not owned by ${OWNER_ROLE}.`);
  step(`Checked: ${own[0].total} tables, views and sequences, all owned by ${OWNER_ROLE}`);
}

/**
 * One phase of db/seed-demo.sql (R39): the lines from its "-- BEGIN phase N" banner to
 * its "-- END phase N" banner. Every other line is blanked rather than cut, so a
 * Postgres error position still names the right line of db/seed-demo.sql.
 * @param {string} sql the whole file
 * @param {number} phase
 * @returns {string}
 */
function seedDemoPhase(sql, phase) {
  const lines = sql.split('\n');
  const begin = lines.findIndex((l) => new RegExp(`^-- BEGIN phase ${phase}(?![0-9])`).test(l));
  const end = begin < 0 ? -1 : lines.findIndex((l, i) => i > begin && new RegExp(`^-- END phase ${phase}\\s*$`).test(l));
  if (begin < 0 || end < 0) {
    const known = lines.map((l) => /^-- BEGIN phase ([0-9]+)/.exec(l)?.[1]).filter(Boolean);
    throw new Refused(`db/seed-demo.sql has no phase ${phase} (its phases: ${known.join(', ')}). Nothing was changed.`);
  }
  return lines.map((l, i) => (i >= begin && i <= end ? l : '')).join('\n');
}

// The phases of db/seed-demo.sql that may be added to a database holding real projects:
// phase 10 (R39) reads only reference data and phase 2's example account and writes only
// its own example rows (tests/api/example-projects.test.js compares every table).
const SAFE_ON_REAL_DATA = new Set([10]);

/**
 * --seed-demo-only: add db/seed-demo.sql, or one phase of it (--phase N), to a database
 * that is already initialised. The real-data guard is checked inside the transaction,
 * under INIT_LOCK, so the count of real projects cannot change between check and load.
 * @throws {Refused} when the database is not initialised, or holds a real project and
 *   the request is the whole file or a phase not in SAFE_ON_REAL_DATA
 */
async function runSeedDemoOnly(client, s) {
  const file = 'seed-demo.sql';
  let demo;
  if (s.seedPhase === undefined) {
    [demo] = prepareFiles([file]);
  } else {
    const section = seedDemoPhase(stripPsqlMeta(readSql(file), file), s.seedPhase);
    const { sql, opened } = withoutOwnTransaction(section, file);
    if (opened !== 1) throw new Error(`db/${file}: phase ${s.seedPhase} must be wrapped in one BEGIN … COMMIT (found ${opened}).`);
    demo = { file: `${file} (phase ${s.seedPhase})`, sql };
  }
  await withTransaction(client, async () => {
    const existing = await existingRelations(client);
    if (!existing.includes('users')) {
      throw new Refused(`The database "${s.database}" is not initialised (no users table). Run without --seed-demo-only first.`);
    }
    // A database with real content (any project that is not an example) takes only the
    // phases proven to leave real rows alone, checked on every call: a mistyped
    // --phase 9 would publish example text on SRCA's own indicators.
    if (s.seedPhase === undefined || !SAFE_ON_REAL_DATA.has(s.seedPhase)) {
      const { rows } = await client.query('select count(*)::int as n from projects where not is_example');
      const n = rows[0].n;
      const holds = `The database "${s.database}" holds ${n} real project${n === 1 ? '' : 's'}`;
      if (n > 0 && s.seedPhase === undefined) {
        throw new Refused(
          `${holds}, so the whole of db/${file} is not loaded:\n` +
            '  its phase 9 publishes example text on real indicators. Nothing was changed.\n' +
            '  Load only the phase you need, e.g. the example projects: --seed-demo-only --phase 10',
        );
      }
      if (n > 0) {
        throw new Refused(
          `${holds}, so phase ${s.seedPhase} of db/${file} is not loaded:\n` +
            '  it may change rows that are not examples (phase 9 publishes example text on real indicators). Nothing was changed.\n' +
            `  Only phase ${[...SAFE_ON_REAL_DATA].join(', ')} may be added to a database with real projects: --seed-demo-only --phase 10`,
        );
      }
    }
    await runPrepared(client, demo, OWNER_ROLE);
  });
}

/**
 * --sync-app-password: after srca/prod/db-app is rotated in Secrets Manager, set the same
 * password on the role. main() then signs in as srca_app to prove it, and the app
 * servers must be restarted to read the new secret.
 */
async function runSyncAppPassword(client, appCreds) {
  await withTransaction(client, () => setAppPassword(client, appCreds.password));
}

// What --migrate has applied. Created on first use, owned by srca_owner like every other
// table. The app has no use for it, so srca_app gets nothing (the default privileges
// would give it read and write); srca_readonly may read it.
const MIGRATIONS_TABLE = `
  create table if not exists schema_migrations (
    name        text primary key check (name ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9][a-z0-9-]*[.]sql$'),
    sha256      text not null check (sha256 ~ '^[0-9a-f]{64}$'),
    applied_at  timestamptz not null default now(),
    applied_by  text not null default session_user
  )`;

/**
 * --migrate: apply one db/migrations/ file to a built database, once. Steps, all in one
 * transaction under INIT_LOCK: cap lock waits at 5 s; refuse an uninitialised database;
 * create schema_migrations if needed (as srca_owner) and take srca_app's rights on it
 * away; refuse a file whose name is already recorded; run the file as srca_owner,
 * printing its notices; record name, SHA-256 and who ran it; check ownership. The hash is
 * of the file as read, before its BEGIN/COMMIT are blanked, so it matches `sha256sum`.
 * @throws {Refused} when the database is not initialised or the file was applied before
 */
async function runMigrate(client, s) {
  const { name, path: file } = s.migration;
  const raw = readFileSync(file, 'utf8');
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const label = `migrations/${name}`; // error positions read db/migrations/<name>:line:col
  const prepared = { file: label, sql: withoutOwnTransaction(stripPsqlMeta(raw, label), label).sql };
  step(`File:   db/${label}, sha256 ${sha256}`);

  await withTransaction(client, async () => {
    // A lock the migration waits for (an ALTER TABLE needs ACCESS EXCLUSIVE) queues every
    // later read of that table behind it, so wait at most 5 s, then fail and change
    // nothing. Stopping the runner would not end the wait on the server. A file's own
    // SET LOCAL lock_timeout comes later in the same transaction, so it still wins.
    await client.query("set local lock_timeout = '5s'");
    const existing = await existingRelations(client);
    if (!existing.includes('users')) {
      throw new Refused(`The database "${s.database}" is not initialised (no users table). A migration changes a built database; run db-init without --migrate first.`);
    }
    const { rows } = await client.query(`select pg_has_role(current_user, $1, 'SET') as can_set`, [OWNER_ROLE]);
    if (!rows[0].can_set) throw new Error(`${s.masterUser} cannot SET ROLE ${OWNER_ROLE}; db/roles.sql should have granted it.`);

    // Created as srca_owner so it is owned like every other table (checkOwnership below
    // would fail otherwise). The REVOKE runs every time, which also removes the rights
    // srca_owner's default privileges hand srca_app when the table is first created.
    await client.query(`set role ${client.escapeIdentifier(OWNER_ROLE)}`);
    await client.query(MIGRATIONS_TABLE);
    await client.query(`revoke all on schema_migrations from ${client.escapeIdentifier(APP_ROLE)}`);
    const { rows: applied } = await client.query('select name, sha256, applied_at, applied_by from schema_migrations order by name');
    await client.query('reset role');

    const prior = applied.find((m) => m.name === name);
    if (prior) {
      const changed = prior.sha256 === sha256 ? '' : '\n  The file has changed since then. Never edit an applied migration: write a new one.';
      throw new Refused(
        `${name} was already applied to "${s.database}" on ${prior.applied_at.toISOString()} by ${prior.applied_by}.${changed}\n` +
          '  Nothing was run and nothing was changed.',
      );
    }
    step(applied.length ? `Applied before: ${applied.map((m) => m.name).join(', ')}` : 'No migrations applied before this one');

    // The file's own RAISE NOTICE / WARNING (rows a data step left out, for example) and
    // Postgres's notices (an IF NOT EXISTS that skipped) are part of its report.
    const showNotice = (n) => step(`  ${n.severity || 'NOTICE'}: ${n.message}${n.detail ? ` (${n.detail})` : ''}`);
    client.on('notice', showNotice);
    try {
      await runPrepared(client, prepared, OWNER_ROLE);
    } catch (err) {
      // 55P03 is lock_not_available: the 5 s lock_timeout above ran out.
      if (err.cause?.code === '55P03') {
        err.message +=
          '\n  Another session holds a lock on a table this file changes (pg_stat_activity: look for "idle in transaction"). Run it again when that session has ended.';
      }
      throw err;
    } finally {
      client.off('notice', showNotice);
    }
    await client.query(`set role ${client.escapeIdentifier(OWNER_ROLE)}`);
    await client.query('insert into schema_migrations (name, sha256, applied_by) values ($1, $2, $3)', [name, sha256, s.masterUser]);
    await client.query('reset role');
    step(`Recorded ${name} in schema_migrations`);
    await checkOwnership(client, s);
  });
}

/**
 * --check: report the roles, whether the master user may SET ROLE srca_owner, whether
 * the database is empty, initialised, or neither (objects but no users table), and the
 * migrations recorded. Reads only; opens no transaction.
 * @returns {Promise<boolean>} true when the database is initialised (has `users`)
 */
async function runCheck(client, s) {
  const existing = await existingRelations(client);
  const roles = {};
  for (const r of [OWNER_ROLE, APP_ROLE, 'srca_readonly']) roles[r] = await roleExists(client, r);
  step(`Roles: ${Object.entries(roles).map(([r, ok]) => `${r} ${ok ? 'exists' : 'missing'}`).join(', ')}`);
  if (roles[OWNER_ROLE]) {
    const { rows } = await client.query(`select pg_has_role(current_user, $1, 'SET') as can_set`, [OWNER_ROLE]);
    step(`${s.masterUser} ${rows[0].can_set ? 'can' : 'cannot'} SET ROLE ${OWNER_ROLE}`);
  }
  if (existing.includes('users')) {
    step(`Initialised: ${existing.length} tables, views and sequences in public`);
  } else if (existing.length) {
    step(`Not initialised, but public already has ${existing.length} objects (${existing.slice(0, 5).join(', ')}); db-init would refuse`);
  } else {
    step('Empty: ready for db-init');
  }
  if (existing.includes('schema_migrations')) {
    const { rows } = await client.query('select name, applied_at from schema_migrations order by name');
    step(`Migrations applied: ${rows.length ? rows.map((m) => `${m.name} (${m.applied_at.toISOString().slice(0, 10)})`).join(', ') : 'none'}`);
  } else if (existing.includes('users')) {
    step('Migrations applied: none (no schema_migrations table yet)');
  }
  return existing.includes('users');
}

// ---------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------

/**
 * Read the settings, collect the credentials (before connecting, so a prompt never
 * holds a connection open), connect as the master user, run the chosen mode, close the
 * connection, then for init and --sync-app-password sign in as srca_app to prove the
 * password. Returns the exit code for success; failures are thrown and handled below.
 */
async function main() {
  const s = readSettings(process.argv.slice(2));
  if (s.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const started = Date.now();
  const what = {
    init: `initialise with roles.sql, schema.sql, seed.sql${s.seedDemo ? ', seed-demo.sql' : ''}`,
    check: 'check only (changes nothing)',
    'seed-demo-only': s.seedPhase === undefined ? 'add seed-demo.sql to an initialised database' : `add phase ${s.seedPhase} of seed-demo.sql to an initialised database`,
    'sync-app-password': `set ${APP_ROLE}'s password from its secret`,
    migrate: `apply the migration ${s.migration?.name} once`,
  }[s.mode];
  say('SRCA database initialiser');
  step(`Target: database ${s.database} on ${s.host}:${s.port}, ${s.tls ? 'TLS verified with certs/rds-global-bundle.pem' : 'no TLS (localhost)'}`);
  step(`Mode:   ${what}`);

  const master = await masterCredentials(s);
  const needsApp = s.mode === 'init' || s.mode === 'sync-app-password';
  const appCreds = needsApp ? await appCredentials(s) : undefined;
  s.masterUser = master.user;

  const client = await connect(s, master);
  stage = 'connected';
  let initialised = false;
  try {
    const info = await describeSession(client);
    step(`Connected as ${info.user} to PostgreSQL ${info.version}${info.tls ? ` over ${info.tls}` : ' without TLS'}${info.superuser ? ' (superuser)' : ''}`);
    if (info.version_num < 160000) {
      throw new Error('PostgreSQL 16 or later is required (db/roles.sql grants role membership WITH SET).');
    }
    if (s.mode === 'check') initialised = await runCheck(client, s);
    else if (s.mode === 'init') await runInit(client, s, appCreds);
    else if (s.mode === 'seed-demo-only') await runSeedDemoOnly(client, s);
    else if (s.mode === 'migrate') await runMigrate(client, s);
    else await runSyncAppPassword(client, appCreds);
  } finally {
    await client.end().catch(() => {});
  }

  // The sign-in check needs the committed password, so it runs on a new connection after
  // the master's has closed. --check tries it only when a secret id was given, so a
  // plain --check never prompts for srca_app's password.
  if (needsApp) await verifyAppLogin(s, appCreds);
  else if (s.mode === 'check' && initialised && s.appSecretId) await verifyAppLogin(s, await appCredentials(s));

  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (s.mode === 'init') {
    say(`Done in ${secs} s. The database is ready; the app connects as ${APP_ROLE}.`);
    if (!s.seedDemo) say('  For the demo data, run again with --seed-demo-only.');
  } else if (s.mode === 'sync-app-password') {
    say(`Done in ${secs} s. Restart the app servers so they read the new secret (infra/DB_INIT.md).`);
  } else if (s.mode === 'migrate') {
    say(`Done in ${secs} s. ${s.migration.name} is applied and recorded; a second run will refuse.`);
  } else {
    say(`Done in ${secs} s.`);
  }
  return 0;
}

// Top level: exit code 2 for a refusal, 1 for a failure, with a sentence saying whether
// anything was committed (from `stage`). Only err.message is printed, never the error
// object, because pg errors can carry the statement and its parameters.
try {
  process.exitCode = await main();
} catch (err) {
  if (err instanceof Refused) {
    console.error(`\nRefused: ${err.message}`);
    process.exitCode = EXIT_REFUSED;
  } else {
    console.error(`\ndb-init failed: ${err.message}`);
    if (stage === 'committed') {
      console.error('  The database changes above were committed; only what came after them failed.');
    } else if (stage === 'connected') {
      console.error('  Nothing was changed in the database (it all runs in one transaction). Fix the cause and run it again.');
    }
    process.exitCode = 1;
  }
}
