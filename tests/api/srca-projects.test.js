// scripts/load-srca-projects.mjs on a database built like the demo site: SRCA's real
// programmes replace the example data, the deck's figures become approved baseline
// entries with their source, the remaining placeholders are filled, and a second run
// changes nothing.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { createUser } = await import('../helpers/auth.js');
const { main } = await import('../../scripts/load-srca-projects.mjs');
const { PROJECTS, BLOCKS, AS_OF } = await import('../../scripts/srca-projects/data.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');
const cms = await import('../../src/services/cms.js');

let admin;
let first;

before(async () => {
  await cms.syncRegistry();
  admin = await createUser({ roles: ['admin'] });
  first = await main(['--apply', '--as', admin.email, '--content-dir', '/nonexistent'], { log: () => {} });
  clearSettingsCache();
  cms.clearCache();
});

test('example data is turned off and the eight programmes are published, tagged and real', async () => {
  assert.equal(first.applied, true);
  const setting = await db('settings').where({ key: 'show_example_data' }).first('value');
  assert.equal(JSON.parse(JSON.stringify(setting.value)), false);
  const rows = await db('projects').whereIn('slug', PROJECTS.map((p) => p.slug)).orderBy('id').select('slug', 'status', 'is_published', 'is_example', 'published_version_id');
  assert.deepEqual(rows.map((r) => r.slug), PROJECTS.map((p) => p.slug));
  for (const r of rows) {
    assert.equal(r.is_published, true, r.slug);
    assert.equal(r.is_example, false, r.slug);
    assert.ok(r.published_version_id, `${r.slug} has published text`);
  }
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.slug, r.status])), Object.fromEntries(PROJECTS.map((p) => [p.slug, p.status])));
  const tags = await db('project_tag_links as l').join('projects as p', 'p.id', 'l.project_id').join('project_tags as t', 't.id', 'l.tag_id').where('p.slug', 'local-building-crews').orderBy('t.sort_order').pluck('t.slug');
  assert.deepEqual(tags, ['basic-needs', 'job-creation']);
});

test('active programmes start their check-in plan today: nothing is overdue', async () => {
  const past = await db('checkins as c')
    .join('project_checkin_rules as r', 'r.id', 'c.rule_id')
    .join('projects as p', 'p.id', 'r.project_id')
    .whereIn('p.slug', PROJECTS.map((p) => p.slug))
    .where('c.due_date', '<', db.raw('srca_today()'))
    .count('* as n')
    .first();
  assert.equal(Number(past.n), 0);
});

test('the deck’s figures are public, each traceable to its baseline entry and source', async () => {
  const results = Object.fromEntries((await db('v_public_results').select('key', 'value', 'as_of_date', 'is_example')).map((r) => [r.key, r]));
  assert.equal(Number(results.people_served.value), 977 + 450 + 65);
  assert.equal(Number(results.employees.value), 110);
  assert.equal(results.people_served.as_of_date, AS_OF);
  assert.ok(Object.values(results).every((r) => !r.is_example), 'no example figure is public');
  const entries = await db('field_reports').where({ client_app_version: 'srca-program-data' }).select('status', 'note', 'is_example');
  assert.equal(entries.length, PROJECTS.filter((p) => p.figures.length).length);
  for (const e of entries) {
    assert.equal(e.status, 'approved');
    assert.match(e.note, /SR&C program data, November 2026/);
  }
});

test('the remaining placeholders are filled and no page shows example data', async () => {
  const blocks = await db('content_blocks').whereIn('key', BLOCKS.map((b) => b.key)).select('key', 'is_placeholder');
  assert.equal(blocks.length, BLOCKS.length);
  assert.deepEqual(blocks.filter((b) => b.is_placeholder).map((b) => b.key), []);

  for (const path of ['/', '/about/impact', '/projects/school-fees', '/our-work/job-creation', '/get-involved/donate', '/about/accountability']) {
    const res = await request.get(path).expect(200);
    assert.doesNotMatch(res.text, /badge--example/, `${path}: no Example badge`);
  }
  const impact = parse((await request.get('/about/impact').expect(200)).text);
  const people = impact.querySelectorAll('.results-table tbody tr').find((tr) => tr.querySelector('.results-table__label').text === 'People served');
  assert.equal(people.querySelector('.results-table__value').text, '1,492');
  assert.equal(impact.querySelectorAll('[data-impact-card]').length, PROJECTS.length);
  const jobs = parse((await request.get('/our-work/job-creation').expect(200)).text);
  assert.match(jobs.querySelector('[data-cms-key="our_work.jobs.goals.body"]').text, /a job first, then a business/);
});

test('a second run changes nothing', async () => {
  const again = await main(['--apply', '--as', admin.email, '--content-dir', '/nonexistent'], { log: () => {} });
  const changed = again.steps.filter((s) => !['exists', 'recorded', 'pinned', 'same', 'same text', 'already off'].includes(s.outcome));
  assert.deepEqual(changed, []);
});

test('the dry run is the default and writes nothing', async () => {
  const before = await db('audit_log').count('* as n').first();
  const dry = await main(['--as', admin.email], { log: () => {} });
  assert.equal(dry.applied, false);
  const after = await db('audit_log').count('* as n').first();
  assert.equal(Number(after.n), Number(before.n));
});
