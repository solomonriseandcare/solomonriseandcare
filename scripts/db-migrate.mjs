#!/usr/bin/env node
// Local database migrations: `npm run db:migrate` applies every db/migrations/*.sql
// file the local database (DB_NAME) has not recorded yet, in name order, with the same
// runner production uses (scripts/db-init.mjs --migrate: one transaction per file, run
// as srca_owner, recorded in schema_migrations, refused the second time).
//
// For a local database built before a release that added a migration, so it gets the
// new columns without `npm run db:reset` wiping its data. A database freshly built by
// db:reset already has everything in db/schema.sql; on it each file changes nothing and
// is simply recorded. Production uses the db-init bundle from CloudShell instead
// (infra/DB_INIT.md, "Applying a migration"); this script refuses NODE_ENV=production.
//
//   npm run db:migrate              apply what is pending
//   npm run db:migrate -- --check   list applied and pending files, change nothing
//   npm run db:migrate -- --i-mean-it   needed to change srca_redesign_dev (house rule 6)

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { DB_DIR, ROOT_DIR, envValue, loadLocalEnv } from './lib/dbsetup.mjs';

loadLocalEnv();

// Empty means unset, as in src/config.js: an empty DB_NAME= gets the default.
const NODE_ENV = envValue('NODE_ENV');
const DB_ADMIN_URL = envValue('DB_ADMIN_URL');
const DB_NAME = envValue('DB_NAME', 'srca');
const checkOnly = process.argv.includes('--check');

if (NODE_ENV === 'production') {
  console.error('Refusing to run with NODE_ENV=production. Production migrations go through the db-init bundle (infra/DB_INIT.md).');
  process.exit(1);
}
// Databases holding someone's real content (final polish house rule 6, as db-reset and
// db-init): applying a migration is a real change, so it is refused unless the person
// running it says so on purpose. --check only reads.
const PROTECTED_DATABASES = new Set(['srca_redesign_dev']);
if (PROTECTED_DATABASES.has(DB_NAME) && !checkOnly && !process.argv.includes('--i-mean-it')) {
  console.error(`Refusing to migrate "${DB_NAME}": it holds real content. Use your own database (DB_NAME=srca_yourname), or add --i-mean-it if you really mean to change this one.`);
  process.exit(1);
}
if (!DB_ADMIN_URL) {
  console.error('DB_ADMIN_URL is not set. Copy .env.example to .env and fill in the local Postgres superuser URL.');
  process.exit(1);
}

const admin = new URL(DB_ADMIN_URL);
const host = admin.hostname.replace(/^\[|\]$/g, '');
const port = admin.port || '5432';
const files = readdirSync(path.join(DB_DIR, 'migrations')).filter((f) => f.endsWith('.sql')).sort();

const target = new URL(DB_ADMIN_URL);
target.pathname = `/${DB_NAME}`;
const client = new pg.Client({ connectionString: target.toString() });
try {
  await client.connect();
} catch (err) {
  console.error(`Could not connect to the database "${DB_NAME}" on ${host}:${port}: ${err.message}`);
  console.error('Is Postgres running (docker start srca-pg), and has the database been built (npm run db:reset)?');
  process.exit(1);
}
const { rows: [{ built }] } = await client.query("select to_regclass('public.media') is not null as built");
const { rows: [{ has }] } = await client.query("select to_regclass('public.schema_migrations') is not null as has");
const applied = new Set(has ? (await client.query('select name from schema_migrations')).rows.map((r) => r.name) : []);
await client.end();

if (!built) {
  console.error(`"${DB_NAME}" is not an SRCA database yet. Build it with npm run db:reset (and npm run seed:demo for example data).`);
  process.exit(1);
}

const pending = files.filter((f) => !applied.has(f));
console.log(`Database "${DB_NAME}" on ${host}:${port}`);
for (const f of files) console.log(`  ${applied.has(f) ? 'applied ' : 'pending '} ${f}`);
if (checkOnly || !pending.length) {
  console.log(pending.length ? `${pending.length} pending. Run npm run db:migrate to apply.` : 'Up to date: nothing to apply.');
  process.exit(0);
}

for (const f of pending) {
  console.log(`\nApplying ${f}`);
  const out = spawnSync(
    process.execPath,
    ['scripts/db-init.mjs', '--no-tls', '--host', host, '--port', port, '--database', DB_NAME, '--migrate', `db/migrations/${f}`],
    {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        SRCA_MASTER_USER: decodeURIComponent(admin.username),
        SRCA_MASTER_PASSWORD: decodeURIComponent(admin.password),
      },
    },
  );
  process.stdout.write(out.stdout ?? '');
  process.stderr.write(out.stderr ?? '');
  if (out.status !== 0) {
    console.error(`\n${f} was not applied (it runs in one transaction, so nothing from it was changed). Fix the cause above and run npm run db:migrate again.`);
    process.exit(1);
  }
}
console.log(`\nDone: ${pending.length} ${pending.length === 1 ? 'migration' : 'migrations'} applied. Restart the server (npm run dev) to use them.`);
