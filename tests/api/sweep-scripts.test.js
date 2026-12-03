// Regression tests for the scripts area's overnight sweep (2026-12-02). Each test names
// the script and the problem it pins down.
//
// The load-srca-projects tests run the loader on a demo database (as
// srca-projects.test.js does) and stop chosen runs part-way with a test-only trigger
// that raises an error on one UPDATE: to the loader that looks the same as a dropped
// connection at that statement. The triggers are added with the superuser of
// DB_ADMIN_URL on this file's own disposable database and dropped again straight away.
// These tests run in order and build on each other's runs.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createTestApp } from '../helpers/app.js';
import { registerTeardown } from '../helpers/testDb.js';
import { ROOT_DIR, migrateChildArgs } from '../../scripts/lib/dbsetup.mjs';

const { db, dbName } = await createTestApp({ files: ['seed-demo.sql'] });
const { createUser } = await import('../helpers/auth.js');
const { main } = await import('../../scripts/load-srca-projects.mjs');
const { PROJECTS, CHANGE_NOTE } = await import('../../scripts/srca-projects/data.js');
const cms = await import('../../src/services/cms.js');
const metrics = await import('../../src/services/metrics.js');
const website = await import('../../src/services/approvals-website.js');

const su = new pg.Client({ connectionString: Object.assign(new URL(process.env.DB_ADMIN_URL), { pathname: `/${dbName}` }).toString() });
await su.connect();
registerTeardown(() => su.end()); // runs before the database is dropped

let admin;
before(async () => {
  await cms.syncRegistry();
  admin = await createUser({ roles: ['admin'] });
});

const run = ({ log = () => {} } = {}) => main(['--apply', '--as', admin.email, '--content-dir', '/nonexistent'], { log });
const bySlug = (slug) => db('projects').where({ slug }).first();
const project = (slug) => PROJECTS.find((p) => p.slug === slug);

/** Make the next loader run stop at the UPDATE of projects that matches `when`. */
async function stopAt(when) {
  await su.query("create or replace function sweep_stop() returns trigger language plpgsql as $$ begin raise exception 'sweep test: the run stopped here'; end $$");
  await su.query(`create trigger sweep_stop before update on projects for each row when (${when}) execute function sweep_stop()`);
}
const clearStop = () => su.query('drop trigger if exists sweep_stop on projects');

// ---------------------------------------------------------------------------------
// load-srca-projects.mjs: a new programme is created in several commits (create, the
// planned-to-active switch, save text, publish text). A run that stops between them
// left a public project the next run reported as "exists" and never finished.
test('load-srca-projects: the next run finishes a programme an earlier run left half-made', async () => {
  // Stopped at School fees' planned-to-active switch: created, public, no text.
  await stopAt("new.slug = 'school-fees' and old.status = 'planned' and new.status = 'active'");
  await assert.rejects(run(), /the run stopped here/);
  await clearStop();
  const half = await bySlug('school-fees');
  assert.equal(half.status, 'planned');
  assert.equal(half.published_version_id, null);

  // Stopped at Safe home repairs' publish: its text waits as the loader's own draft.
  await stopAt("new.slug = 'safe-homes' and new.published_version_id is distinct from old.published_version_id");
  await assert.rejects(run(), /the run stopped here/);
  await clearStop();
  const drafted = await bySlug('safe-homes');
  assert.ok(drafted.draft_version_id);
  assert.equal(drafted.published_version_id, null);

  // The next run (stopped later, at Food support's address; see the next test).
  await stopAt("new.slug = 'food-support' and old.slug is distinct from new.slug");
  const third = await run().catch(() => null);
  await clearStop();

  for (const slug of ['school-fees', 'safe-homes']) {
    const row = await bySlug(slug);
    assert.ok(row.published_version_id, `${slug} has published text`);
    const live = await db('project_versions').where({ id: row.published_version_id }).first();
    assert.equal(live.summary, project(slug).summary, slug);
    assert.equal(live.goals, project(slug).goals, slug);
    assert.equal(live.change_note, CHANGE_NOTE, slug);
    assert.equal(row.status, project(slug).status, slug);
  }
  // School fees became active, with its check-in plan from today on only.
  const school = await bySlug('school-fees');
  const checkins = await db('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').where('r.project_id', school.id).select('c.due_date', db.raw('c.due_date < srca_today() as past'));
  assert.ok(checkins.length > 0, 'School fees has check-ins');
  assert.ok(checkins.every((c) => !c.past), 'none of them overdue');
  // (School fees was finished by the second run, before it stopped at Safe home repairs.)
  if (third) assert.ok(third.steps.some((s) => s.item === project('safe-homes').name && s.outcome === 'finish'));
});

// createProject committed the project under a name-based address and the loader set
// the fixed one in a separate UPDATE; a run that stopped between the two made the next
// run (which looks projects up by the fixed address) create the programme again.
test('load-srca-projects: a run stopped right after creating a programme does not create it twice', async () => {
  await run();
  const food = project('food-support');
  const rows = await db('projects').where({ name: food.name, is_example: false }).whereNull('deleted_at').select('slug', 'published_version_id');
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].slug, 'food-support');
  assert.ok(rows[0].published_version_id);
  // Settled: one more run changes nothing.
  const again = await run();
  const changed = again.steps.filter((s) => !['exists', 'recorded', 'pinned', 'same', 'same text', 'already off'].includes(s.outcome));
  assert.deepEqual(changed, []);
});

// The numbers the loader creates were found again only by their published label, so
// a number staff renamed was created a second time (public and approved).
test('load-srca-projects: a number the loader created and staff renamed is not created again', async () => {
  const wash = await db('metric_definitions').where({ key: 'wash_stations_built' }).first();
  await metrics.saveMetricText(wash.id, { label: 'Water and toilet stations finished', definitionText: 'Staff wrote this.', dedupeRuleText: 'Each once.' }, { user: admin, changeNote: 'Renamed by staff' });
  await metrics.publishMetricText(wash.id, { user: admin });

  const out = await run();
  assert.deepEqual(out.steps.filter((s) => s.step === 'number' && s.outcome === 'create'), []);
  const keys = await db('metric_definitions').where('key', 'like', 'wash_stations_built%').pluck('key');
  assert.deepEqual(keys, ['wash_stations_built']);
  assert.ok(out.steps.some((s) => s.step === 'number' && s.item === 'Wash stations built' && s.outcome === 'kept (edited)'));
});

// Step 6 checked each block, then saved it later with no lock and no updatedAt: an
// editor's save that landed in between was replaced and published under the loader's
// note. The owner's save is made by a separate process while the loader is between
// its plan and its write (spawnSync blocks this process until it is done).
test('load-srca-projects: an editor’s save between the plan and the write is never published over', async () => {
  const key = 'contact.people.empty';
  const OLDER = 'Older words this loader published.';
  const OWNER = 'OWNER WORDING saved in the editor';
  await website.saveBlock(key, { textValue: OLDER, changeNote: CHANGE_NOTE }, { user: admin });
  await website.publishChanges({ keys: [key] }, { user: admin });

  const child = `
    const website = await import(${JSON.stringify(pathToFileURL(path.join(ROOT_DIR, 'src/services/approvals-website.js')).href)});
    const { closeDb } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT_DIR, 'src/db.js')).href)});
    await website.saveBlock(${JSON.stringify(key)}, { textValue: ${JSON.stringify(OWNER)}, changeNote: 'The owner’s edit' }, { user: { id: ${Number(admin.id)}, roles: ['admin'] } });
    await closeDb();`;
  let saved = null;
  const log = (line) => {
    if (saved || !new RegExp(`\\btext\\s+publish\\s+${key.replace(/\./g, '\\.')}$`).test(line)) return;
    saved = spawnSync(process.execPath, ['--input-type=module', '-e', child], { cwd: ROOT_DIR, env: process.env, encoding: 'utf8', timeout: 60_000 });
  };
  let outcome = 'finished';
  try {
    await run({ log });
  } catch (err) {
    outcome = err.message;
  }
  assert.ok(saved, 'the loader planned to publish the block');
  assert.equal(saved.status, 0, saved.stderr);

  const block = await website.getBlock(key);
  assert.equal(block.live?.textValue, OLDER, 'nothing was published over the owner’s save');
  assert.equal(block.draft?.textValue, OWNER, 'the owner’s draft is still there');
  assert.match(outcome, /changed in the editor while this was running/);
});

// ---------------------------------------------------------------------------------
// offline.mjs re-raised the child's signal on itself while its own forwarding handlers
// were still installed, so they caught it and the wrapper exited 0.
test('offline.mjs ends by the signal that ended its command, and passes an exit code through', () => {
  const wrap = (code) => spawnSync(process.execPath, ['scripts/offline.mjs', '--', 'node', '-e', code], { cwd: ROOT_DIR, encoding: 'utf8', timeout: 30_000 });
  for (const sig of ['SIGTERM', 'SIGINT']) {
    const res = wrap(`process.kill(process.pid, '${sig}')`);
    assert.equal(res.signal, sig, `${sig}: status ${res.status}`);
  }
  assert.equal(wrap('process.exit(3)').status, 3);
  assert.equal(wrap('').status, 0);
});

// ---------------------------------------------------------------------------------
// db-migrate accepted --i-mean-it for srca_redesign_dev but did not pass it on, and the
// db-init child refused the file under the same rule. Nothing here reaches a database:
// db-init is pointed at a closed port (127.0.0.1:9), as in db-guards.test.js, and the
// protected database is never created.
test('db:migrate passes --i-mean-it on to db-init, which then gets past its own guard', () => {
  const file = readdirSync(path.join(ROOT_DIR, 'db', 'migrations')).filter((f) => f.endsWith('.sql')).sort()[0];
  const base = { host: '127.0.0.1', port: '9', database: 'srca_redesign_dev', file };
  assert.ok(!migrateChildArgs({ ...base, argv: [] }).includes('--i-mean-it'), 'not passed on unless given');
  const args = migrateChildArgs({ ...base, argv: ['--i-mean-it'] });
  const res = spawnSync(process.execPath, args, {
    cwd: ROOT_DIR,
    env: { PATH: process.env.PATH, SRCA_MASTER_USER: 'nobody', SRCA_MASTER_PASSWORD: 'nothing' },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.notEqual(res.status, 0, 'it still fails here, to connect');
  assert.doesNotMatch(res.stderr, /holds real content/);
});

// ---------------------------------------------------------------------------------
// cloudshell-bundle's fail() called process.exit, which skips the `finally` that
// removes the staging folders. A copy of the script runs in a scratch root that links
// to the repository's inputs (so the repository's dist/ is never touched), with a PATH
// that has node and npm but no zip and a TMPDIR of its own.
test('bundle:db removes its temporary folders when it fails after staging began', () => {
  const npm = process.env.PATH.split(path.delimiter).map((d) => path.join(d, 'npm')).find((f) => existsSync(f));
  assert.ok(npm, 'npm is on PATH');
  const work = mkdtempSync(path.join(os.tmpdir(), 'sweep-bundle-'));
  try {
    const root = path.join(work, 'root');
    const tmp = path.join(work, 'tmp');
    const bin = path.join(work, 'bin');
    for (const d of [path.join(root, 'scripts'), tmp, bin]) mkdirSync(d, { recursive: true });
    copyFileSync(path.join(ROOT_DIR, 'scripts', 'cloudshell-bundle.mjs'), path.join(root, 'scripts', 'cloudshell-bundle.mjs'));
    for (const f of ['scripts/db-init.mjs', 'scripts/lib', 'certs', 'infra', 'db', 'package.json', 'node_modules']) {
      symlinkSync(path.join(ROOT_DIR, f), path.join(root, f));
    }
    symlinkSync(process.execPath, path.join(bin, 'node'));
    symlinkSync(npm, path.join(bin, 'npm'));
    const res = spawnSync(process.execPath, [path.join(root, 'scripts', 'cloudshell-bundle.mjs')], {
      cwd: root,
      env: { PATH: bin, TMPDIR: tmp, HOME: process.env.HOME },
      encoding: 'utf8',
      timeout: 120_000,
    });
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /the "zip" command is not installed/);
    assert.deepEqual(readdirSync(tmp).filter((n) => n.startsWith('srca-db-init-')), []);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
