// The three impact numbers, chosen from the tracked public indicators (final polish R32,
// Julian's call 17). The default (the key_figures setting's code default) reproduces the
// three the site always showed; an admin changes a slot in Website and Home and Our
// impact follow; every figure has its "As of {date}" line; non-public, example, retired
// and unknown indicators are refused (422); a Website editor gets 403 and a read-only
// view; each change is audited settings.update with before and after.
//
// How it works: the key_figures setting holds three slots (education, water, jobs),
// each naming an indicator key and optionally an area (pillar) to count over. Home,
// Our impact and Reports' At a glance all read the same three slots, so they always
// agree. When no row is stored the code default in SETTING_DEFAULTS applies.
// Set-up: one app and database, example data off, the stored key_figures row removed
// so the default applies, and one real project with one approved entry (7 wash
// stations, 3 employees, 250 trees). The admin and editor sign in through the real
// pages (createUser + signIn).

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn } from '../helpers/auth.js';

const { request, db, agent } = await createTestApp();
const { clearSettingsCache, SETTING_DEFAULTS } = await import('../../src/services/settings.js');

// The numbers and "As of" lines of the three headline figures, in slot order.
const html = (res) => parse(res.text, { comment: false });
const numbers = (doc) => doc.querySelectorAll('.impact-figure').map((f) => f.querySelector('.impact-figure__number').text.trim());
const asOfLines = (doc) => doc.querySelectorAll('.impact-figure').map((f) => f.querySelector('[data-cms-key="impact.results.as_of"]')?.text.trim() ?? null);

const ctx = {};

async function makeMetric(key, { isPublic = true, isExample = false, retired = false, pillarKey = null } = {}) {
  const existing = await db('metric_definitions').where({ key }).first('id');
  if (existing) return existing.id;
  const pillar = pillarKey ? await db('pillars').where({ key: pillarKey }).first('id') : null;
  const [m] = await db('metric_definitions')
    .insert({
      key,
      unit: 'people',
      value_type: 'integer',
      aggregation: 'sum',
      period: 'all_time',
      pillar_id: pillar?.id ?? null,
      is_public: isPublic,
      approved_at: isPublic ? db.fn.now() : null,
      is_example: isExample,
      retired_at: retired ? db.fn.now() : null,
    })
    .returning('id');
  const [v] = await db('metric_definition_versions')
    .insert({ metric_definition_id: m.id, version_no: 1, label: `Label of ${key}`, definition_text: `What ${key} means.`, dedupe_rule_text: `Rule for ${key}.` })
    .returning('id');
  await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return m.id;
}

async function approvedEntry(projectId, visitDate, values) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: 'business_metrics',
    submitted_by: ctx.fieldUser,
    device_created_at: new Date(),
    visit_date: visitDate,
    gps_status: 'skipped',
    status: 'approved',
    reviewed_by: ctx.reviewer,
    reviewed_at: new Date(),
    client_app_version: 'test',
  });
  for (const [key, value] of Object.entries(values)) {
    const metric = await db('metric_definitions').where({ key }).first('id');
    await db('field_metric_values').insert({ report_id: id, metric_definition_id: metric.id, value });
  }
}

before(async () => {
  await db('settings').insert({ key: 'show_example_data', value: JSON.stringify(false) }).onConflict('key').merge();
  await db('settings').where({ key: 'key_figures' }).del();
  clearSettingsCache();
  const users = await db('users')
    .insert([
      { email: `field-${randomUUID()}@example.org`, status: 'invited' },
      { email: `reviewer-${randomUUID()}@example.org`, status: 'invited' },
    ])
    .returning('id');
  ctx.fieldUser = users[0].id;
  ctx.reviewer = users[1].id;
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const focus = await db('focus_areas').where({ key: 'water' }).first('id');
  const province = await db('provinces').orderBy('id').first('id');
  const [p] = await db('projects')
    .insert({ slug: 'kf-tanks', name: 'Key figure tanks', project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Gizo', status: 'active', start_date: '2026-01-05', is_published: true })
    .returning('id');
  ctx.project = p.id;
  await makeMetric('kf_trees');
  await makeMetric('kf_private', { isPublic: false });
  await makeMetric('kf_example', { isExample: true });
  await makeMetric('kf_retired', { retired: true });
  // The indicators of the default figures (wash_stations_built is the loader's, not
  // seed.sql's), made public with entries behind them.
  await makeMetric('wash_stations_built');
  await db('metric_definitions').whereIn('key', ['wash_stations_built', 'employees', 'people_served']).update({ is_public: true, approved_at: db.fn.now() });
  await approvedEntry(ctx.project, '2026-05-04', { wash_stations_built: 7, employees: 3, kf_trees: 250 });
});

// The default's education slot counts people_served over the education area, which
// has no entries here, so it reads 0 with no date while the other two show 7 and 3.
describe('the default (key_figures code default)', () => {
  test('reproduces the three figures the site showed before (education share, water, jobs)', () => {
    assert.deepEqual(
      SETTING_DEFAULTS.key_figures.map((f) => [f.id, f.metric, f.pillar]),
      [
        ['education', 'people_served', 'education'],
        ['water', 'wash_stations_built', null],
        ['jobs', 'employees', null],
      ],
    );
  });

  test('Home and Our impact show them with an "As of" line for each figure that has data', async () => {
    const home = html(await request.get('/').expect(200));
    const impact = html(await request.get('/about/impact').expect(200));
    assert.deepEqual(numbers(home), ['0', '7', '3']);
    assert.deepEqual(numbers(impact), numbers(home));
    assert.deepEqual(asOfLines(impact), [null, 'As of May 4, 2026', 'As of May 4, 2026']);
    assert.equal(impact.querySelector('.impact-figure').getAttribute('data-cms-source'), 'key_figure:education');
  });
});

// Review finding (integration): Reports and documents' At a glance shows only once a
// figure has a value above 0 and its as-of date; with none it is left out, not 0 / 0 / 0.
describe('Reports and documents: At a glance', () => {
  test('with an approved figure above 0 the block shows the three figures', async () => {
    const page = html(await request.get('/about/reports').expect(200));
    assert.ok(page.querySelector('.reports-glance'), 'At a glance is there');
    assert.deepEqual(numbers(page), ['0', '7', '3']);
  });

  test('with no approved figure behind any slot the block is left out', async () => {
    await makeMetric('kf_none');
    const slots = SETTING_DEFAULTS.key_figures.map((f) => ({ ...f, metric: 'kf_none', pillar: null }));
    await db('settings').insert({ key: 'key_figures', value: JSON.stringify(slots) }).onConflict('key').merge();
    clearSettingsCache();
    try {
      const page = html(await request.get('/about/reports').expect(200));
      assert.equal(page.querySelector('.reports-glance'), null, 'no 0 / 0 / 0 block');
      assert.deepEqual(numbers(page), []);
      assert.ok(page.querySelector('main'), 'the page itself still renders');
    } finally {
      await db('settings').where({ key: 'key_figures' }).del();
      clearSettingsCache();
    }
  });
});

// Only public, approved, real and current indicators may be chosen, so a headline
// number can never be private, example or retired data.
describe('an admin changes a figure (POST /admin/website/key-figures)', () => {
  let a;
  let csrf;
  before(async () => {
    const admin = await createUser({ roles: ['admin'] });
    a = agent();
    ({ csrfToken: csrf } = await signIn(a, admin));
    ctx.admin = admin;
  });

  test('the Website page offers every tracked indicator, the non-public ones disabled', async () => {
    const page = html(await a.get('/admin/website?page=projects').expect(200));
    const select = page.querySelector('#figure-water-metric');
    assert.ok(select, 'the no-JS form');
    const options = select.querySelectorAll('option');
    const values = options.map((o) => o.getAttribute('value'));
    assert.ok(values.includes('kf_trees'));
    assert.ok(!values.includes('kf_example'), 'no example indicator');
    assert.ok(!values.includes('kf_retired'), 'no retired indicator');
    const priv = options.find((o) => o.getAttribute('value') === 'kf_private');
    assert.ok(priv.hasAttribute('disabled'));
    assert.match(priv.text, /Not on the website yet/);
    const json = await a.get('/admin/website/key-figures').set('Accept', 'application/json').expect(200);
    assert.equal(json.body.canManage, true);
    assert.equal(json.body.slots.length, 3);
  });

  test('changing a slot changes Home and Our impact, and is audited', async () => {
    await a.post('/admin/website/key-figures').type('form').send({ _csrf: csrf, slot: 'water', metric: 'kf_trees', pillar: '' }).expect(303);
    clearSettingsCache();
    const impact = html(await request.get('/about/impact').expect(200));
    assert.deepEqual(numbers(impact), ['0', '250', '3']);
    const home = html(await request.get('/').expect(200));
    assert.deepEqual(numbers(home), ['0', '250', '3']);
    const audit = await db('audit_log').where({ action: 'settings.update', entity_id: 'key_figures' }).orderBy('id', 'desc').first();
    assert.ok(audit, 'audited');
    assert.equal(audit.before.key_figures[1].metric, 'wash_stations_built');
    assert.equal(audit.after.key_figures[1].metric, 'kf_trees');
    // JSON (the editor's panel), back to the default.
    const out = await a.post('/admin/website/key-figures').set('X-CSRF-Token', csrf).send({ slot: 'water', metric: 'wash_stations_built', pillar: '' }).expect(200);
    assert.equal(out.body.changed, true);
    clearSettingsCache();
    assert.deepEqual(numbers(html(await request.get('/about/impact').expect(200))), ['0', '7', '3']);
  });

  for (const [metric, why] of [
    ['kf_private', 'not public'],
    ['kf_example', 'an example'],
    ['kf_retired', 'retired'],
    ['no_such_thing', 'unknown'],
  ]) {
    test(`an indicator that is ${why} is refused (422) and nothing changes`, async () => {
      const res = await a.post('/admin/website/key-figures').set('X-CSRF-Token', csrf).send({ slot: 'jobs', metric, pillar: '' }).expect(422);
      assert.ok(res.body.error.message);
      clearSettingsCache();
      const row = await db('settings').where({ key: 'key_figures' }).first('value');
      assert.equal(row.value[2].metric, 'employees');
    });
  }

  test('an unknown slot or area is refused (422)', async () => {
    await a.post('/admin/website/key-figures').set('X-CSRF-Token', csrf).send({ slot: 'nope', metric: 'kf_trees', pillar: '' }).expect(422);
    await a.post('/admin/website/key-figures').set('X-CSRF-Token', csrf).send({ slot: 'jobs', metric: 'kf_trees', pillar: 'nowhere' }).expect(422);
  });
});

describe('a Website editor', () => {
  test('sees the choice read-only and gets 403 from the route', async () => {
    const editor = await createUser({ roles: ['editor'] });
    const a = agent();
    const { csrfToken } = await signIn(a, editor);
    const page = html(await a.get('/admin/website?page=projects').expect(200));
    assert.equal(page.querySelector('#figure-water-metric'), null);
    assert.match(page.querySelector('#key-figures').text, /An admin chooses these figures/);
    const json = await a.get('/admin/website/key-figures').set('Accept', 'application/json').expect(200);
    assert.equal(json.body.canManage, false);
    await a.post('/admin/website/key-figures').set('X-CSRF-Token', csrfToken).send({ slot: 'water', metric: 'kf_trees', pillar: '' }).expect(403);
  });
});
