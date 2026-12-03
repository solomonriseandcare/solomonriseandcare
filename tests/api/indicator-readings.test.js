// Final polish R31 (call 16: "see and filter through all of the different indicators
// they have and what numbers those are on at that point"): Data → Indicators. Each
// aggregation kind (sum, latest, max, a percentage), the as-of cut-off at the period's
// last day, "In this period", goal targets, each filter (project, area of work,
// search, show removed), examples off, a removed indicator, drafts and deleted
// projects left out, baseline entries in, and the page itself.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in an admin and a field worker, switches example data off
// (the launch state), and builds indicators of each aggregation kind (sum, latest, max,
// a percentage), plus a removed one and an example one, and projects in each state
// (live with goals, deleted, draft, example). Entries are inserted directly with fixed
// visit dates around the October 2026 window (WIN), so every reading has one right
// answer no matter when the suite runs.
// Why it matters: Data → Indicators is where staff read "where each number stands now"
// for reports. Each kind of number must be combined the way it means (a percentage is
// never added), and drafts, deleted projects and examples must never inflate it.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const readings = await import('../../src/services/indicator-readings.js');
const { setSetting, clearSettingsCache } = await import('../../src/services/settings.js');

const tag = randomUUID().slice(0, 6).replace(/[^a-z]/g, 'x');
// The reporting window most tests read: October 2026. Readings are "as of" its last day.
const WIN = { from: '2026-10-01', to: '2026-10-31' };
let admin;
let field;
// m holds the indicator ids by name; p the project ids.
const m = {};
const p = {};

// An indicator (metric definition with a first published version) of a given kind.
async function metric(key, { unit = 'people', aggregation = 'sum', label, example = false, retired = false, isPublic = false } = {}) {
  const [row] = await db('metric_definitions')
    .insert({ key: `${key}_${tag}`, unit, value_type: unit === 'percent' ? 'decimal' : 'integer', aggregation, period: 'all_time', is_example: example, retired_at: retired ? new Date() : null })
    .returning('id');
  const [v] = await db('metric_definition_versions').insert({ metric_definition_id: row.id, version_no: 1, label: label ?? `${key} ${tag}`, definition_text: 'Test meaning.' }).returning('id');
  await db('metric_definitions').where({ id: row.id }).update({ published_version_id: v.id, ...(isPublic ? { is_public: true, approved_at: new Date(), approved_by: admin.id } : {}) });
  return Number(row.id);
}

// A project in a given state, optionally with a goal on one indicator.
async function project(name, { pillar = 'education', example = false, deleted = false, draft = false, goal = null, mode = 'goal' } = {}) {
  const focus = await db('focus_areas as f').join('pillars as pl', 'pl.id', 'f.pillar_id').where('pl.key', pillar).first('f.id');
  const type = await db('project_types').first('id');
  const province = await db('provinces').first('id');
  const [row] = await db('projects')
    .insert({
      slug: `ind-${randomUUID().slice(0, 8)}`,
      name,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: 'Auki',
      status: 'active',
      start_date: '2025-06-01',
      is_example: example,
      is_draft: draft,
      deleted_at: deleted ? new Date() : null,
      // mode 'ongoing' with a goal: switched to Ongoing, the old goal kept stored
      // (services/projects.js keeps it so switching back restores it).
      ...(goal ? { progress_mode: mode, goal_metric_id: goal.metric, goal_target: goal.target } : {}),
    })
    .returning('id');
  return Number(row.id);
}

/** An entry with numbers; approved unless said otherwise. */
async function entry(projectId, visitDate, values, { status = 'approved', example = false, baseline = false } = {}) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: 'visit',
    submitted_by: field.id,
    device_created_at: new Date(`${visitDate}T00:00:00Z`),
    visit_date: visitDate,
    gps_status: 'skipped',
    client_app_version: baseline ? 'srca-program-data' : 'test',
    is_example: example,
  });
  await db('field_metric_values').insert(Object.entries(values).map(([k, value]) => ({ report_id: id, metric_definition_id: m[k], value })));
  if (status !== 'pending_review') await db('field_reports').where({ id }).update({ status, reviewed_by: admin.id, reviewed_at: new Date() });
  return id;
}

// The row for one indicator in a readings answer.
const rowOf = (out, key) => out.rows.find((r) => r.id === m[key]);

before(async () => {
  admin = await signedInCookie(['admin']);
  field = await signedInCookie(['field']);
  // Launch state: example data hidden (this file's own database, dropped after it).
  await setSetting('show_example_data', false, null);
  clearSettingsCache();

  m.served = await metric('served', { label: `People reached ${tag}`, isPublic: true });
  m.staff = await metric('staff', { unit: 'employees', aggregation: 'latest', label: `Staff ${tag}` });
  m.biggest = await metric('biggest', { unit: 'students', aggregation: 'max', label: `Biggest class ${tag}` });
  m.pct = await metric('pct', { unit: 'percent', aggregation: 'latest', label: `Attendance ${tag}` });
  m.gone = await metric('gone', { label: `Old count ${tag}`, retired: true });
  m.example = await metric('sample', { label: `Example count ${tag}`, example: true });

  p.a = await project(`Ind School A ${tag}`, { goal: { metric: m.served, target: 200 } });
  p.b = await project(`Ind Water B ${tag}`, { pillar: 'basic_needs', goal: { metric: m.served, target: 100 } });
  p.deleted = await project(`Ind Deleted ${tag}`, { deleted: true });
  p.draft = await project(`Ind Draft ${tag}`, { draft: true });
  p.example = await project(`Ind Example ${tag}`, { example: true });

  // Project A: before the period, in it, and after its last day (cut off).
  await entry(p.a, '2026-09-10', { served: 40, staff: 3, biggest: 30, pct: 50, gone: 5 });
  await entry(p.a, '2026-10-05', { served: 60, staff: 5, biggest: 25, pct: 70 });
  await entry(p.a, '2026-11-02', { served: 1000, staff: 50, biggest: 99, pct: 99 });
  // Project B: a baseline entry (counts) and one in the period.
  await entry(p.b, '2026-08-01', { served: 10, staff: 2, biggest: 45 }, { baseline: true });
  await entry(p.b, '2026-10-20', { served: 15, staff: 4, pct: 90 });
  // Never counted: waiting, rejected, a deleted project, a draft, example rows while hidden.
  await entry(p.a, '2026-10-06', { served: 500 }, { status: 'pending_review' });
  await entry(p.deleted, '2026-10-07', { served: 700, staff: 70 });
  await entry(p.draft, '2026-10-07', { served: 800 });
  await entry(p.example, '2026-10-07', { served: 900, example: 9 }, { example: true });
});

// Each aggregation kind read as of the period's last day: sum adds every approved
// value, latest takes each project's newest, max the highest, and a percentage is
// averaged across projects.
describe('readings by each indicator’s own rule (as of the period’s last day)', () => {
  test('sum adds every approved value; In this period is what the period added', async () => {
    const r = rowOf(await readings.indicatorReadings(WIN), 'served');
    assert.equal(r.now, 40 + 60 + 10 + 15, 'pending, deleted, draft, example and after-the-period values left out; baseline in');
    assert.equal(r.inPeriod, 75);
    assert.equal(r.nowText, '125 people');
    assert.equal(r.inPeriodText, '75 people');
    assert.equal(r.asOf, '2026-10-20');
    assert.equal(r.target, 300, 'the two projects’ goal targets added up');
    assert.equal(r.targetPct, 41);
    assert.equal(r.onWebsite, true);
    assert.equal(r.sourcesHref, `/admin/projects/numbers/${m.served}/sources`);
    const a = r.projects.find((x) => x.id === p.a);
    assert.deepEqual([a.reading, a.target, a.pct, a.href], [100, 200, 50, `/admin/projects/${p.a}`]);
    assert.ok(!r.projects.some((x) => [p.deleted, p.draft, p.example].includes(x.id)));
  });

  test('latest adds each project’s latest; the change since the day before the period', async () => {
    const r = rowOf(await readings.indicatorReadings(WIN), 'staff');
    assert.equal(r.now, 5 + 4);
    assert.equal(r.inPeriod, 9 - (3 + 2));
    assert.equal(r.inPeriodText, '+4 employees');
    assert.equal(r.onWebsite, false);
    assert.equal(r.sourcesHref, null);
  });

  test('max takes the highest', async () => {
    const r = rowOf(await readings.indicatorReadings(WIN), 'biggest');
    assert.equal(r.now, 45);
    assert.equal(r.inPeriod, 0);
    assert.equal(r.inPeriodText, 'No change');
  });

  test('a percentage is averaged, never added', async () => {
    const r = rowOf(await readings.indicatorReadings(WIN), 'pct');
    assert.equal(r.now, 80, 'the latest of A (70) and of B (90), averaged');
    assert.equal(r.nowText, '80%');
    assert.equal(r.inPeriodText, '+30%', 'from 50% the day before the period');
    assert.equal(readings.combine({ aggregation: 'sum', percent: true }, [60, 90], [50, 70, 90]), 70, 'a summed percentage averages its entries');
  });

  test('the cut-off moves with the period', async () => {
    const r = rowOf(await readings.indicatorReadings({ from: '2026-11-01', to: '2026-11-30' }), 'served');
    assert.equal(r.now, 1125);
    assert.equal(r.inPeriod, 1000);
    const early = rowOf(await readings.indicatorReadings({ from: '2026-08-01', to: '2026-08-31' }), 'served');
    assert.equal(early.now, 10);
  });
});

// Targets count only projects working toward a goal, so an Ongoing project's stored
// goal never makes the percentage look further along than it is.
describe('targets: only projects working toward the goal (v_project_goal_progress’s goal_countable)', () => {
  test('an Ongoing project’s stored goal is no target; a project with no goal adds to Now, not to the %', async () => {
    m.reached = await metric('reached', { label: `Families reached ${tag}` });
    const goalProject = await project(`Ind Goal G ${tag}`, { goal: { metric: m.reached, target: 100 } });
    const ongoing = await project(`Ind Ongoing O ${tag}`, { goal: { metric: m.reached, target: 900 }, mode: 'ongoing' });
    const noGoal = await project(`Ind No goal N ${tag}`);
    await entry(goalProject, '2026-10-10', { reached: 50 });
    await entry(ongoing, '2026-10-10', { reached: 20 });
    await entry(noGoal, '2026-10-11', { reached: 500 });

    const r = rowOf(await readings.indicatorReadings(WIN), 'reached');
    assert.equal(r.now, 570, 'every live project’s reading counts in Now');
    assert.equal(r.target, 100, 'the Ongoing project’s stored 900 is not a target');
    assert.equal(r.targetPct, 50, 'the goal project’s 50 of 100, not 570 of the target');
    const o = r.projects.find((x) => x.id === ongoing);
    assert.deepEqual([o.reading, o.target, o.targetText, o.pct], [20, null, null, null], 'no “Goal target” on the Ongoing row');
    const n = r.projects.find((x) => x.id === noGoal);
    assert.deepEqual([n.reading, n.target, n.pct], [500, null, null]);
    const g = r.projects.find((x) => x.id === goalProject);
    assert.deepEqual([g.reading, g.target, g.pct], [50, 100, 50]);

    const res = await request.get(`/admin/data?range=custom&from=${WIN.from}&to=${WIN.to}&q=${encodeURIComponent(`Families reached ${tag}`)}`).set('Cookie', admin.cookie).expect(200);
    assert.match(res.text, /100 people <span class="muted">\(50% of the goal\)<\/span>/);
  });
});

// Each filter on the page, and the address read safely (an unknown or malformed value
// falls back instead of failing).
describe('filters', () => {
  test('project: only that project’s readings and indicators', async () => {
    const out = await readings.indicatorReadings(WIN, { project: p.b });
    assert.equal(rowOf(out, 'served').now, 25);
    assert.deepEqual(rowOf(out, 'served').projects.map((x) => x.id), [p.b]);
    assert.ok(!rowOf(out, 'biggest') || rowOf(out, 'biggest').now === 45);
    assert.equal(rowOf(out, 'gone'), undefined);
  });

  test('area of work: projects in that area only', async () => {
    const out = await readings.indicatorReadings(WIN, { pillar: 'education' });
    assert.equal(rowOf(out, 'served').now, 100, 'project A only');
    const none = await readings.indicatorReadings(WIN, { pillar: 'nope_area' });
    assert.ok(!none.rows.some((r) => Object.values(m).includes(r.id)));
  });

  test('search: part of the name, % and _ are letters', async () => {
    const out = await readings.indicatorReadings(WIN, { q: `staff ${tag}` });
    assert.deepEqual(out.rows.map((r) => r.id), [m.staff]);
    assert.equal((await readings.indicatorReadings(WIN, { q: '%' })).rows.length, 0);
  });

  test('a removed indicator shows only with Show removed', async () => {
    assert.equal(rowOf(await readings.indicatorReadings(WIN), 'gone'), undefined);
    const r = rowOf(await readings.indicatorReadings(WIN, { removed: true }), 'gone');
    assert.equal(r.removed, true);
    assert.equal(r.now, 5);
  });

  test('examples off: example indicators, entries and projects are left out; on: they count', async () => {
    assert.equal(rowOf(await readings.indicatorReadings(WIN), 'example'), undefined);
    await setSetting('show_example_data', true, null);
    clearSettingsCache();
    try {
      const out = await readings.indicatorReadings(WIN);
      assert.equal(rowOf(out, 'example').now, 9);
      assert.equal(rowOf(out, 'served').now, 125 + 900);
    } finally {
      await setSetting('show_example_data', false, null);
      clearSettingsCache();
    }
  });

  test('the address is read safely', () => {
    assert.deepEqual(readings.parseIndicatorFilters({ project: '12', pillar: 'basic_needs', q: '  people\u0000 ', removed: '1' }), { project: 12, pillar: 'basic_needs', q: 'people', removed: true });
    assert.deepEqual(readings.parseIndicatorFilters({ project: '1 or 1=1', pillar: 'Water;drop', q: ['a', 'b'], removed: 'yes' }), { project: null, pillar: null, q: 'a', removed: false });
  });
});

// The page itself: the figures, the filter form, the mobile chips and screen-reader
// text for an empty figure.
describe('the page', () => {
  const page = (url) => request.get(url).set('Cookie', admin.cookie);
  test('the Indicators section: figures, the projects in details, the filter form keeping the period', async () => {
    const res = await page(`/admin/data?range=custom&from=${WIN.from}&to=${WIN.to}&q=${encodeURIComponent(`People reached ${tag}`)}`).expect(200);
    assert.match(res.text, /<section class="card data-card ind-card" id="indicators" aria-labelledby="ind-title">/);
    assert.match(res.text, /<h2 id="ind-title" class="card__title data-card__title">Indicators<\/h2>/);
    assert.match(res.text, new RegExp(`<h3 class="ind__name">People reached ${tag}</h3>`));
    assert.match(res.text, /<dd class="ind__now">125 people<\/dd>/);
    assert.match(res.text, /<summary>2 projects<span class="visually-hidden"> for People reached/);
    assert.match(res.text, new RegExp(`<a href="/admin/projects/${p.a}">Ind School A ${tag}</a>`));
    assert.match(res.text, /Where does this number come from\?/);
    assert.match(res.text, /<label class="field__label" for="ind-project">Project<\/label>/);
    assert.match(res.text, /<label class="field__label" for="ind-pillar">Area of work<\/label>/);
    assert.match(res.text, /<label for="ind-removed">Show removed<\/label>/);
    assert.match(res.text, /<input type="hidden" name="range" value="custom">/);
    // The filter that is on is a chip inside the form (a folded phone toolbar opens
    // and counts it), its link keeps the period; "Clear all filters" keeps it too.
    const form = res.text.slice(res.text.indexOf('<form class="toolbar ind-filters"'), res.text.indexOf('</form>', res.text.indexOf('<form class="toolbar ind-filters"')));
    assert.match(form, new RegExp(`<a class="filter-chip" href="/admin/data\\?range=custom&amp;from=${WIN.from}&amp;to=${WIN.to}#indicators" data-filter-chip="q"><span>Search: <strong>People reached ${tag}</strong>`));
    assert.match(form, new RegExp(`<a class="filter-chips__clear" href="/admin/data\\?range=custom&amp;from=${WIN.from}&amp;to=${WIN.to}#indicators">Clear all filters</a>`));
    assert.doesNotMatch(res.text, /\sstyle="/);
    assert.ok(!res.text.includes(`Ind Deleted ${tag}`) && !res.text.includes(`Ind Draft ${tag}`), 'drafts and deleted projects are not offered or listed');
  });

  test('on a phone the active filters are chips the folded toolbar counts (area of work, Show removed)', async () => {
    const res = await page(`/admin/data?range=30d&pillar=basic_needs&removed=1`).expect(200);
    const start = res.text.indexOf('<form class="toolbar ind-filters"');
    const form = res.text.slice(start, res.text.indexOf('</form>', start));
    const chips = [...form.matchAll(/data-filter-chip="([a-z]+)"/g)].map((x) => x[1]);
    assert.deepEqual(chips, ['pillar', 'removed']);
    assert.match(form, /<span>Area of work: <strong>Basic human needs<\/strong><\/span>/);
    assert.match(form, /href="\/admin\/data\?range=30d&amp;removed=1#indicators" data-filter-chip="pillar"/, 'removing one keeps the other and the period');
    assert.match(form, /href="\/admin\/data\?range=30d&amp;pillar=basic_needs#indicators" data-filter-chip="removed"/);
    const none = await page('/admin/data?range=30d').expect(200);
    assert.doesNotMatch(none.text, /data-filter-chip=/, 'no filter on, no chips: the fold stays closed');
  });

  test('no figure: the dash is hidden from screen readers, the words read instead', async () => {
    await metric('empty', { unit: 'employees', aggregation: 'latest', label: `Nothing counted ${tag}` });
    const res = await page(`/admin/data?range=custom&from=${WIN.from}&to=${WIN.to}&q=${encodeURIComponent(`Nothing counted ${tag}`)}`).expect(200);
    assert.match(res.text, /<dd class="ind__now"><span aria-hidden="true">–<\/span><span class="visually-hidden">No approved entries yet<\/span><\/dd>/);
    assert.match(res.text, /<dt>In this period<\/dt><dd><span aria-hidden="true">–<\/span><span class="visually-hidden">Nothing yet<\/span><\/dd>/);
    assert.doesNotMatch(res.text, /<dd[^>]*>–<span class="visually-hidden">/, 'no bare dash before the hidden words');
  });

  test('editors and View only see it too (insights.view); a filter with no match says so', async () => {
    const viewer = await signedInCookie(['viewer']);
    const res = await request.get('/admin/data?q=zzzz-no-such-indicator').set('Cookie', viewer.cookie).expect(200);
    assert.match(res.text, /No indicator matches these filters\./);
  });
});
