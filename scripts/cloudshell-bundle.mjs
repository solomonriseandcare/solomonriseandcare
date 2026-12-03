#!/usr/bin/env node
// Writes dist/srca-db-init.zip (npm run bundle:db): everything scripts/db-init.mjs needs
// to build the production database from an AWS CloudShell VPC environment (§17.4), and
// to migrate it later (--migrate, infra/DB_INIT.md "Applying a migration").
//
// A VPC environment in our private subnets has no internet access (there is no NAT
// gateway), so nothing can be downloaded or npm-installed there, and the CloudShell
// "Upload file" action is not available in VPC environments. The zip therefore carries
// its own copy of pg and reaches the VPC environment through S3 (infra/DB_INIT.md).
//
// Contents, relative to the zip root:
//   package.json                    minimal: "type": "module", no install step
//   scripts/db-init.mjs             the initialiser
//   scripts/lib/dbsetup.mjs         shared helpers (readSql, describeSqlError, ...)
//   scripts/lib/sqltx.mjs           blanks each file's own BEGIN/COMMIT
//   db/*.sql                        roles, schema, seed, seed-demo
//   db/migrations/*.sql             every migration, for db-init --migrate
//   certs/rds-global-bundle.pem     RDS certificate authorities, for verified TLS
//   infra/db-init-endpoints.yaml    the temporary endpoints stack
//   infra/DB_INIT.md                the runbook
//   node_modules/                   pg and its runtime dependency tree only
//
// The dependency tree comes from `npm ls --all --omit=dev --json --long`, walked from
// pg, and is copied from this checkout's node_modules. The zip is then unpacked into a
// temporary directory outside the repository (so Node cannot fall back to the repo's
// node_modules) and db-init is loaded from there as a smoke test.
//
// Uses the system `zip`/`unzip` commands, like scripts/zip.mjs.
//
// Secrets: none go in. The bundle holds code, SQL, the public RDS certificate bundle and
// the runbook; the passwords are read at run time from Secrets Manager or a prompt
// (scripts/db-init.mjs). The printed SHA-256 lets the person in CloudShell check that
// the file they copied through S3 is the one built here.

import { spawnSync } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'srca-db-init.zip');

const FILES = [
  'scripts/db-init.mjs',
  'scripts/lib/dbsetup.mjs',
  'scripts/lib/sqltx.mjs',
  'certs/rds-global-bundle.pem',
  'infra/db-init-endpoints.yaml',
  'infra/DB_INIT.md',
];
const SQL_FILES = ['roles.sql', 'schema.sql', 'seed.sql', 'seed-demo.sql'];
// db-init --migrate accepts only files in db/migrations/, so the bundle carries them all.
const MIGRATIONS_DIR = path.join(root, 'db', 'migrations');
const MIGRATIONS = existsSync(MIGRATIONS_DIR) ? readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort() : [];

/** The temporary folders made in step 3, removed by fail() as well as by the `finally`. */
const temps = [];

/**
 * Print why the bundle cannot be built and exit 1. process.exit does not run `finally`
 * blocks, so the staging and check folders (once step 3 has made them) are removed here
 * first; otherwise every failed attempt would leave two srca-db-init-* folders in the
 * system temp directory.
 */
function fail(msg) {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
  console.error(`bundle:db failed: ${msg}`);
  process.exit(1);
}

/** spawnSync with text output and a large buffer; a missing command stops the build. */
function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (res.error?.code === 'ENOENT') fail(`the "${cmd}" command is not installed.`);
  return res;
}

// --- 1. Inputs --------------------------------------------------------------------------
for (const f of [...FILES, ...SQL_FILES.map((f) => `db/${f}`)]) {
  if (!existsSync(path.join(root, f))) {
    const hint = f.startsWith('certs/')
      ? ' Download it: curl -fsS -o certs/rds-global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem'
      : '';
    fail(`${f} is missing.${hint}`);
  }
}
// A sanity check on the certificate bundle: production's RDS is in ap-southeast-2
// (Sydney), so the bundle must hold that region's root CA, or db-init's verified TLS
// would fail in CloudShell with a confusing certificate error.
const pem = readFileSync(path.join(root, 'certs/rds-global-bundle.pem'), 'utf8');
const certs = pem.split(/(?=-----BEGIN CERTIFICATE-----)/).filter((c) => c.includes('BEGIN CERTIFICATE'));
const sydney = certs.map((c) => new X509Certificate(c)).filter((x) => /Amazon RDS ap-southeast-2 Root CA/.test(x.subject));
if (!sydney.length) fail('certs/rds-global-bundle.pem has no Amazon RDS ap-southeast-2 root CA; is it the RDS global bundle?');

// --- 2. pg's runtime dependency tree ----------------------------------------------------
const ls = run('npm', ['ls', '--all', '--omit=dev', '--json', '--long'], { cwd: root });
let tree;
try {
  tree = JSON.parse(ls.stdout);
} catch {
  fail(`npm ls did not return JSON:\n${ls.stderr}`);
}
const pgNode = tree.dependencies?.pg;
if (!pgNode?.path) fail('pg is not installed in node_modules; run npm ci first.');

// node_modules may be a symlink (worktrees share one), so real paths are compared:
// every package copied must live inside the real node_modules.
const modulesDir = realpathSync(path.join(root, 'node_modules'));
const packages = new Map(); // real path -> "name@version"
(function walk(node, name) {
  // Peer dependencies that are not installed (pg-native) have no path: pg does not need them.
  if (!node?.path || node.missing) return;
  const real = realpathSync(node.path);
  if (packages.has(real)) return;
  packages.set(real, `${name}@${node.version}`);
  for (const [dep, child] of Object.entries(node.dependencies ?? {})) walk(child, dep);
})(pgNode, 'pg');

for (const p of packages.keys()) {
  if (!p.startsWith(modulesDir + path.sep)) fail(`${p} is outside node_modules; refusing to copy it.`);
}

// --- 3. Stage ---------------------------------------------------------------------------
const stage = mkdtempSync(path.join(os.tmpdir(), 'srca-db-init-'));
const check = mkdtempSync(path.join(os.tmpdir(), 'srca-db-init-check-'));
temps.push(stage, check);
try {
  for (const f of FILES) cpSync(path.join(root, f), path.join(stage, f));
  for (const f of SQL_FILES) cpSync(path.join(root, 'db', f), path.join(stage, 'db', f));
  for (const f of MIGRATIONS) cpSync(path.join(MIGRATIONS_DIR, f), path.join(stage, 'db', 'migrations', f));

  // Copy each package directory once; a package nested inside another (for example
  // pg/node_modules/pg-connection-string) comes along with its parent.
  const sorted = [...packages.keys()].sort();
  const copied = [];
  for (const p of sorted) {
    if (copied.some((c) => p.startsWith(c + path.sep))) continue;
    cpSync(p, path.join(stage, 'node_modules', path.relative(modulesDir, p)), { recursive: true, dereference: true });
    copied.push(p);
  }

  const pkg = {
    name: 'srca-db-init',
    version: JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version,
    private: true,
    description: 'SRCA production database initialiser for AWS CloudShell (see infra/DB_INIT.md)',
    type: 'module',
    engines: { node: '>=20' },
    scripts: { 'db:init': 'node scripts/db-init.mjs' },
  };
  writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);

  // --- 4. Zip -----------------------------------------------------------------------------
  mkdirSync(path.dirname(out), { recursive: true });
  rmSync(out, { force: true });
  const zip = run('zip', ['-r', '-q', '-X', out, '.', '-x', '*.DS_Store'], { cwd: stage, stdio: 'inherit' });
  if (zip.status !== 0) fail('zip failed.');

  // --- 5. Smoke test: unpack outside the repo and load db-init with only its own modules.
  const unzip = run('unzip', ['-q', out, '-d', check]);
  if (unzip.status !== 0) fail(`unzip failed: ${unzip.stderr}`);
  // A bare environment (PATH only) so nothing local, such as NODE_PATH, helps the
  // unpacked copy find modules it does not carry.
  const help = run(process.execPath, ['scripts/db-init.mjs', '--help'], { cwd: check, env: { PATH: process.env.PATH } });
  if (help.status !== 0) fail(`the unpacked bundle does not start:\n${help.stderr}`);
  const pgLoad = run(process.execPath, ['--input-type=module', '-e', "import pg from 'pg'; new pg.Client(); console.log(typeof pg.Client)"], {
    cwd: check,
    env: { PATH: process.env.PATH },
  });
  if (pgLoad.status !== 0 || pgLoad.stdout.trim() !== 'function') fail(`pg does not load from the bundle:\n${pgLoad.stderr}`);

  const count = (dir) =>
    readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? count(path.join(dir, e.name)) : 1), 0);
  const bytes = readFileSync(out);
  const sha = createHash('sha256').update(bytes).digest('hex');
  console.log(`Wrote ${path.relative(root, out)} (${(statSync(out).size / 1024).toFixed(0)} KB, ${count(check)} files)`);
  console.log(`  pg tree: ${[...packages.values()].sort().join(', ')}`);
  console.log(`  RDS CAs: ${certs.length} certificates, including ${sydney.length} ap-southeast-2 roots`);
  console.log(`  Migrations: ${MIGRATIONS.length ? MIGRATIONS.join(', ') : 'none'}`);
  console.log(`  sha256:  ${sha}`);
  console.log('  Smoke test passed: unpacked outside the repo, db-init and pg load with no other modules.');
} finally {
  rmSync(stage, { recursive: true, force: true });
  rmSync(check, { recursive: true, force: true });
}
