// `npm run seed:demo` (db-reset --seed-demo) refuses a database holding real projects
// (examples-requests 7, the review of R39): db/seed-demo.sql's phase 9 publishes example
// text on real indicators (people_served, employees, wash_stations_built), so the whole
// file is loaded only where every project is example data, as db-init already does.
// --i-mean-it gets past the guard.
//
// Set-up: useTestDb only (no app): the test runs the real script as a child process
// (spawnSync of scripts/db-reset.mjs --seed-demo) against this file's own database,
// and reads the database with a plain pg client so it sees exactly what the script
// left behind. The child gets this file's DB_NAME and admin URL, and NODE_ENV
// development as a developer's shell would have (the script refuses only production).
// It inherits the outbound block from npm test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { registerTeardown, useTestDb } from '../helpers/testDb.js';
import { ROOT_DIR } from '../../scripts/lib/dbsetup.mjs';

const { name, adminUrl } = await useTestDb();
const target = new URL(adminUrl);
target.pathname = `/${name}`;
const client = new pg.Client({ connectionString: target.toString() });
await client.connect();
registerTeardown(() => client.end());

// Runs the real CLI. The 120 s child timeout and 180 s test timeout leave room for
// the full demo seed, which is large.
const seedDemo = (...args) =>
  spawnSync(process.execPath, ['scripts/db-reset.mjs', '--seed-demo', ...args], {
    cwd: ROOT_DIR,
    env: { ...process.env, DB_NAME: name, DB_ADMIN_URL: adminUrl, NODE_ENV: 'development' },
    encoding: 'utf8',
    timeout: 120_000,
  });

// A fingerprint of every metric definition and its versions. If the refused run had
// touched a single label or published version, this sum would change.
const checksum = async () =>
  (
    await client.query(`select md5(coalesce(string_agg(x, '|' order by x), '')) as sum from (
      select md.key || ':' || coalesce(md.is_example::text, '') || ':' || coalesce(md.published_version_id::text, '') as x from metric_definitions md
      union all select v.metric_definition_id || ':' || v.version_no || ':' || coalesce(v.label, '') || ':' || coalesce(v.definition_text, '') from metric_definition_versions v) t`)
  ).rows[0].sum;

// One real (is_example = false) project is enough to refuse. The refusal must be
// total: exit code 1, a message naming the safe alternative (--seed-demo-only
// --phase 10), the metric fingerprint unchanged and no example project inserted.
// Then --i-mean-it proves the override still works for a deliberate reset.
test('seed:demo refuses a database with a real project, changing nothing; --i-mean-it loads it', { timeout: 180_000 }, async () => {
  await client.query(
    `insert into projects (slug, name, project_type_id, focus_area_id, province_id, area_label, status, start_date, is_example)
     select 'real-guard-project', 'A real project', t.id, f.id, (select id from provinces order by id limit 1), 'Area', 'active', '2025-01-01', false
       from project_types t, focus_areas f order by t.id, f.id limit 1`,
  );
  const before = await checksum();
  const refused = seedDemo();
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /holds 1 real project\(s\), so db\/seed-demo\.sql is not loaded/);
  assert.match(refused.stderr, /--seed-demo-only --phase 10\. Nothing was changed\./);
  assert.equal(await checksum(), before, 'metric_definitions and their versions unchanged');
  assert.equal((await client.query('select count(*)::int as n from projects where is_example')).rows[0].n, 0, 'no example project added');

  const loaded = seedDemo('--i-mean-it');
  assert.equal(loaded.status, 0, loaded.stdout + loaded.stderr);
  assert.ok((await client.query('select count(*)::int as n from projects where is_example')).rows[0].n > 0, 'the demo seed loaded');
});
