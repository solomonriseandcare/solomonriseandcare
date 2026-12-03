// Indicator adjustments and field removals in every figure (DECISIONS §158, the
// calculation rules):
//   R1  signed values add up for a Sum indicator; Latest and Max never pick an
//       adjustment;
//   R2  adjustments are not data: they move no "As of" date, are not counted as
//       entries, never choose the newest period (an adjustment counts only when dated
//       inside the window) and never change a project's "last update". A field
//       worker's minus number (an indicator that allows removals) is an ordinary entry;
//   R3  every figure shown is at least 0.
// Checked in the views (Our impact v_public_results, project v_project_results, area
// of work v_pillar_results, goals v_project_goal_progress, v_project_progress,
// v_business_figures), Data -> Indicators (services/indicator-readings.js), goal
// progress (services/progress.js) and the downloads (services/exports.js).
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data); nothing is requested over HTTP. before() makes indicators of each kind,
// two live projects in one area of work plus one for the floor, and approved rows
// inserted directly with fixed dates: field entries (one with a minus number on an
// indicator that allows removals) and adjustment rows shaped as the admin screen makes
// them (entry_type 'adjustment', the reason in note, gps 'skipped', client_app_version
// 'admin', one number, no check-ins). One superuser connection disables the sign
// trigger for a moment to plant an adjustment on a Latest and a Max indicator, which
// the database otherwise refuses, to prove the views skip one anyway (R1's safety net).
// Why it matters: an adjustment quietly changes public numbers; it must change exactly
// the totals and nothing else.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { registerTeardown } from '../helpers/testDb.js';

const { db, dbName } = await createTestApp();
const readings = await import('../../src/services/indicator-readings.js');
const { goalProgressFor } = await import('../../src/services/progress.js');
const exportsSvc = await import('../../src/services/exports.js');
const { setSetting, clearSettingsCache } = await import('../../src/services/settings.js');
const insights = await import('../../src/services/insights.js');

const su = new pg.Client({ connectionString: Object.assign(new URL(process.env.DB_ADMIN_URL), { pathname: `/${dbName}` }).toString() });
await su.connect();
registerTeardown(() => su.end());

const tag = randomUUID().slice(0, 6).replace(/[^a-z]/g, 'x');
let admin;
let admin2;
let field;
const m = {};
const p = {};
const r = {};

async function metric(key, { aggregation = 'sum', period = 'all_time', unit = 'people', removals = false } = {}) {
  const [row] = await db('metric_definitions')
    .insert({ key: `${key}_${tag}`, unit, value_type: 'integer', aggregation, period, is_public: true, approved_at: new Date(), approved_by: admin.id, allows_removals: removals })
    .returning('id');
  const [v] = await db('metric_definition_versions').insert({ metric_definition_id: row.id, version_no: 1, label: `${key} ${tag}`, definition_text: 'Test meaning.' }).returning('id');
  await db('metric_definitions').where({ id: row.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return Number(row.id);
}

async function project(name, { goal = null } = {}) {
  const focus = await db('focus_areas as f').join('pillars as pl', 'pl.id', 'f.pillar_id').where('pl.key', 'education').first('f.id', 'f.pillar_id');
  const type = await db('project_types').first('id');
  const province = await db('provinces').first('id');
  const [row] = await db('projects')
    .insert({
      slug: `adj-${randomUUID().slice(0, 8)}`,
      name,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: 'Auki',
      status: 'active',
      start_date: '2025-06-01',
      is_published: true,
      published_at: new Date(),
      ...(goal ? { progress_mode: 'goal', goal_metric_id: goal.metric, goal_target: goal.target } : {}),
    })
    .returning('id');
  p.pillarId = Number(focus.pillar_id);
  return Number(row.id);
}

/** An approved field entry with numbers. */
async function entry(projectId, visitDate, values) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: 'visit',
    submitted_by: field.id,
    device_created_at: new Date(`${visitDate}T00:00:00Z`),
    visit_date: visitDate,
    gps_status: 'skipped',
    client_app_version: 'test',
  });
  await db('field_metric_values').insert(Object.entries(values).map(([k, value]) => ({ report_id: id, metric_definition_id: m[k], value })));
  await db('field_reports').where({ id }).update({ status: 'approved', reviewed_by: admin.id, reviewed_at: new Date() });
  return id;
}

/** An approved adjustment, as the admin screen makes it (the shared contract). */
async function adjustment(projectId, appliesTo, key, value, { conn = null } = {}) {
  const id = randomUUID();
  const row = [id, projectId, admin.id, appliesTo, admin2.id];
  const sql = `insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status,
                                         client_app_version, note, status, reviewed_by, reviewed_at)
               values ($1, $2, 'adjustment', $3, now(), $4, 'skipped', 'admin', 'Counted twice across the October visits.', 'approved', $5, now())`;
  if (conn) {
    await conn.query(sql, row);
    await conn.query('insert into field_metric_values (report_id, metric_definition_id, value) values ($1, $2, $3)', [id, m[key], value]);
  } else {
    await db.raw(sql.replace(/\$\d/g, '?'), row);
    await db('field_metric_values').insert({ report_id: id, metric_definition_id: m[key], value });
  }
  return id;
}

const num = (v) => (v === null || v === undefined ? null : Number(v));
const publicResult = async (key) => {
  const x = await db('v_public_results').where({ metric_definition_id: m[key] }).first('value', db.raw('as_of_date::text as as_of'), 'source_report_count', db.raw('period_start::text as period_start'));
  return { value: num(x.value), asOf: x.as_of, count: x.source_report_count, periodStart: x.period_start };
};
const projectResult = async (projectId, key) => {
  const x = await db('v_project_results').where({ project_id: projectId, metric_definition_id: m[key] }).first('value', db.raw('as_of_date::text as as_of'), 'source_report_count');
  return x ? { value: num(x.value), asOf: x.as_of, count: x.source_report_count } : null;
};
const pillarResult = async (key) => {
  const x = await db('v_pillar_results').where({ pillar_id: p.pillarId, metric_definition_id: m[key] }).first('value', db.raw('as_of_date::text as as_of'), 'source_report_count');
  return x ? { value: num(x.value), asOf: x.as_of, count: x.source_report_count } : null;
};
const rowOf = (out, key) => out.rows.find((x) => x.id === m[key]);
const ALL = { from: '2026-01-01', to: '2026-12-31' };

before(async () => {
  admin = await signedInCookie(['admin']);
  admin2 = await signedInCookie(['admin']);
  field = await signedInCookie(['field']);
  await setSetting('show_example_data', false, null);
  clearSettingsCache();

  m.served = await metric('served', { removals: true });
  m.monthly = await metric('hours', { period: 'month', unit: 'hours' });
  m.staff = await metric('staff', { aggregation: 'latest', unit: 'employees' });
  m.biggest = await metric('biggest', { aggregation: 'max', unit: 'students' });
  m.floor = await metric('floor', { removals: true });
  m.only = await metric('only');

  p.a = await project(`Adj A ${tag}`, { goal: { metric: m.served, target: 100 } });
  p.b = await project(`Adj B ${tag}`);
  p.c = await project(`Adj C ${tag}`, { goal: { metric: m.floor, target: 10 } });

  // Field data. B's minus number ("Removed / lost") is an ordinary entry.
  await entry(p.a, '2026-05-10', { served: 50, staff: 7, biggest: 9, monthly: 5 });
  await entry(p.a, '2026-06-15', { monthly: 8 });
  await entry(p.b, '2026-05-12', { served: 20 });
  r.removal = await entry(p.b, '2026-05-20', { served: -4 });
  // B is a business with 3 employees (the seeded "employees" indicator, Latest).
  m.employees = Number((await db('metric_definitions').where({ key: 'employees' }).first('id')).id);
  await db('business_profiles').insert({ project_id: p.b, slug: `adj-biz-${tag}`, started_on: '2025-06-01' });
  r.bizEntry = await entry(p.b, '2026-05-12', { employees: 3 });
  await entry(p.c, '2026-04-01', { floor: 5 });
  await entry(p.c, '2026-04-02', { floor: -8 });

  // Adjustments: dated after every entry (they must move no date), in a month newer
  // than the monthly window (must not count, must not move it), inside the window
  // (counts), and the only row of an indicator (no data).
  r.adjServed = await adjustment(p.a, '2026-07-01', 'served', -6);
  r.adjNewMonth = await adjustment(p.a, '2026-08-03', 'monthly', 100);
  r.adjInWindow = await adjustment(p.a, '2026-06-20', 'monthly', 2);
  r.adjOnly = await adjustment(p.a, '2026-05-01', 'only', 5);

  // R1's safety net: adjustments the trigger refuses on Latest and Max indicators,
  // planted with it disabled for one transaction (newer and bigger than the real ones).
  await su.query('begin');
  await su.query('alter table field_metric_values disable trigger field_metric_values_sign_rules');
  r.adjStaff = await adjustment(p.a, '2026-09-01', 'staff', 70, { conn: su });
  r.adjBiggest = await adjustment(p.a, '2026-09-01', 'biggest', 900, { conn: su });
  await adjustment(p.b, '2026-09-01', 'employees', 30, { conn: su });
  await su.query('alter table field_metric_values enable trigger field_metric_values_sign_rules');
  await su.query('commit');
});

describe('Our impact, project and area-of-work figures (views)', () => {
  test('R1: a Sum adds the signed values: entries, the field minus number and the adjustment', async () => {
    assert.equal((await publicResult('served')).value, 50 + 20 - 4 - 6);
    assert.equal((await projectResult(p.a, 'served')).value, 44);
    assert.equal((await projectResult(p.b, 'served')).value, 16);
    assert.equal((await pillarResult('served')).value, 60);
  });

  test('R2: the As of date and the entry count ignore the adjustment; the field minus number counts', async () => {
    assert.deepEqual(await publicResult('served'), { value: 60, asOf: '2026-05-20', count: 3, periodStart: null });
    assert.deepEqual(await projectResult(p.a, 'served'), { value: 44, asOf: '2026-05-10', count: 1 });
    assert.deepEqual(await projectResult(p.b, 'served'), { value: 16, asOf: '2026-05-20', count: 2 });
    assert.deepEqual(await pillarResult('served'), { value: 60, asOf: '2026-05-20', count: 3 });
  });

  test('R2: a monthly figure keeps the newest month of entries; only an adjustment dated in it counts', async () => {
    assert.deepEqual(await publicResult('monthly'), { value: 8 + 2, asOf: '2026-06-15', count: 1, periodStart: '2026-06-01' });
    assert.deepEqual(await projectResult(p.a, 'monthly'), { value: 10, asOf: '2026-06-15', count: 1 });
    assert.deepEqual(await pillarResult('monthly'), { value: 10, asOf: '2026-06-15', count: 1 });
    const counted = await db('v_public_metric_entries').where({ metric_definition_id: m.monthly, counts_in_public_result: true }).pluck('report_id');
    assert.ok(counted.includes(r.adjInWindow) && !counted.includes(r.adjNewMonth));
  });

  test('R1: Latest and Max never pick an adjustment, even one the trigger would refuse', async () => {
    assert.deepEqual(await publicResult('staff'), { value: 7, asOf: '2026-05-10', count: 1, periodStart: null });
    assert.deepEqual(await publicResult('biggest'), { value: 9, asOf: '2026-05-10', count: 1, periodStart: null });
    assert.equal((await projectResult(p.a, 'staff')).value, 7);
    assert.equal((await projectResult(p.a, 'biggest')).value, 9);
  });

  test('an indicator with only an adjustment has no data: no value, no project row', async () => {
    assert.deepEqual(await publicResult('only'), { value: null, asOf: null, count: 0, periodStart: null });
    assert.equal(await projectResult(p.a, 'only'), null);
    assert.equal(await pillarResult('only'), null);
  });

  test('R3: a figure below 0 shows 0 (5 then a removal of 8)', async () => {
    assert.equal((await publicResult('floor')).value, 0);
    assert.equal((await projectResult(p.c, 'floor')).value, 0);
    assert.equal((await pillarResult('floor')).value, 0);
  });

  test('goal progress: signed sum, floored at 0', async () => {
    const goals = await db('v_project_goal_progress').whereIn('project_id', [p.a, p.c]).select('project_id', 'goal_total', 'goal_pct', 'public_goal_total');
    const of = (id) => goals.find((g) => Number(g.project_id) === id);
    assert.equal(num(of(p.a).goal_total), 44);
    assert.equal(of(p.a).goal_pct, 44);
    assert.equal(num(of(p.a).public_goal_total), 44);
    assert.equal(num(of(p.c).goal_total), 0);
    assert.equal(of(p.c).goal_pct, 0);
  });

  test('a project\'s last update and approved entries ignore adjustments; no check-in is ever covered', async () => {
    const pa = await db('v_project_progress').where({ project_id: p.a }).first('approved_report_count', 'public_approved_report_count', db.raw('last_approved_visit_date::text as last'), db.raw('public_last_approved_visit_date::text as public_last'));
    assert.deepEqual(pa, { approved_report_count: 2, public_approved_report_count: 2, last: '2026-06-15', public_last: '2026-06-15' });
  });

  test('business figures never read an adjustment (a newer one planted on employees)', async () => {
    const fig = await db('v_business_figures').where({ project_id: p.b }).first('employees', db.raw('employees_as_of::text as as_of'), 'employees_report_id');
    assert.deepEqual({ employees: num(fig.employees), asOf: fig.as_of, report: fig.employees_report_id }, { employees: 3, asOf: '2026-05-12', report: r.bizEntry });
  });
});

describe('Data -> Indicators (indicator-readings.js)', () => {
  test('Now adds the signed values; As of and entries ignore the adjustment', async () => {
    const x = rowOf(await readings.indicatorReadings(ALL), 'served');
    assert.equal(x.now, 60);
    assert.equal(x.inPeriod, 60);
    assert.equal(x.asOf, '2026-05-20');
    assert.equal(x.periodEntries, 3);
    const a = x.projects.find((pr) => pr.id === p.a);
    assert.deepEqual({ reading: a.reading, asOf: a.asOf, entries: a.entries, pct: a.pct }, { reading: 44, asOf: '2026-05-10', entries: 1, pct: 44 });
  });

  test('In this period includes an adjustment dated in it, and a minus is signed', async () => {
    const july = rowOf(await readings.indicatorReadings({ from: '2026-07-01', to: '2026-07-31' }), 'served');
    assert.equal(july.inPeriod, -6);
    assert.equal(july.inPeriodText, '−6 people');
    assert.equal(july.periodEntries, 0);
    assert.equal(july.now, 60);
  });

  test('Latest and Max skip adjustments; a figure below 0 shows 0', async () => {
    const out = await readings.indicatorReadings(ALL);
    assert.equal(rowOf(out, 'staff').now, 7);
    assert.equal(rowOf(out, 'biggest').now, 9);
    const floor = rowOf(out, 'floor');
    assert.equal(floor.now, 0);
    assert.equal(floor.projects.find((pr) => pr.id === p.c).reading, 0);
  });
});

describe('goal progress (progress.js) and downloads (exports.js)', () => {
  test('goalProgressFor: signed sum floored at 0; Latest update ignores adjustments', async () => {
    const g = await goalProgressFor([p.a, p.c]);
    assert.equal(g.get(p.a).value, 44);
    assert.equal(g.get(p.a).lastApprovedVisitDate, '2026-06-15', 'not the adjustment dated 2026-09-01');
    assert.equal(g.get(p.c).value, 0);
  });

  test('the entries file lists adjustments as Kind "Adjustment", the minus amount a number, the reason in Notes', async () => {
    const out = await db.transaction(async (trx) => {
      const { columns, rows } = await exportsSvc.exportFile(trx, 'entries', { win: null, clock: { calendar: { tz: 'Pacific/Guadalcanal' } } });
      const list = [];
      for await (const row of rows) list.push(row);
      return { columns, list };
    });
    const kind = out.columns.find((c) => c.header === 'Kind');
    const served = out.columns.find((c) => c.header.startsWith(`served ${tag}`));
    const adj = out.list.find((row) => row.id === r.adjServed);
    assert.ok(adj, 'the adjustment is in the file');
    assert.equal(kind.value(adj), 'Adjustment');
    assert.equal(served.value(adj), -6);
    assert.equal(adj.note, 'Counted twice across the October visits.');
    assert.equal(served.value(out.list.find((row) => row.id === r.removal)), -4);
  });

  test('the projects file: signed sums floored at 0, entries and last update without adjustments', async () => {
    const out = await db.transaction(async (trx) => {
      const { rows } = await exportsSvc.exportFile(trx, 'projects', { win: null, clock: { calendar: { tz: 'Pacific/Guadalcanal' } } });
      const list = [];
      for await (const row of rows) list.push(row);
      return list;
    });
    const a = out.find((row) => Number(row.id) === p.a);
    assert.equal(Number(a.metric_totals[String(m.served)]), 44);
    assert.equal(Number(a.metric_totals[String(m.staff)]), 7);
    assert.equal(Number(a.metric_totals[String(m.biggest)]), 9);
    assert.equal(a.approved_entries, 2);
    assert.equal(a.last_update, '2026-06-15');
    assert.equal(Number(out.find((row) => Number(row.id) === p.c).metric_totals[String(m.floor)]), 0);
  });
});

describe('review fixes: every project floored before the total (R3), adjustments are not entries', () => {
  test('a project below 0 adds 0 to Our impact and the area of work, not its minus', async () => {
    m.split = await metric('split', { removals: true });
    await entry(p.a, '2026-05-10', { split: 5 });
    await entry(p.a, '2026-05-11', { split: -10 });
    await entry(p.b, '2026-05-12', { split: 20 });
    assert.equal((await projectResult(p.a, 'split')).value, 0);
    assert.equal((await projectResult(p.b, 'split')).value, 20);
    assert.equal((await publicResult('split')).value, 20);
    assert.equal((await pillarResult('split')).value, 20);
    const x = rowOf(await readings.indicatorReadings(ALL), 'split');
    assert.equal(x.now, 20);
    assert.equal(x.projects.find((pr) => pr.id === p.a).reading, 0);
  });

  test('a project with only adjustments adds nothing anywhere', async () => {
    m.adjOnlyA = await metric('adjonlya');
    await adjustment(p.a, '2026-05-01', 'adjOnlyA', -7);
    await entry(p.b, '2026-05-12', { adjOnlyA: 20 });
    assert.equal(await projectResult(p.a, 'adjOnlyA'), null);
    assert.equal((await publicResult('adjOnlyA')).value, 20);
    assert.equal((await pillarResult('adjOnlyA')).value, 20);
    const x = rowOf(await readings.indicatorReadings(ALL), 'adjOnlyA');
    assert.equal(x.now, 20);
    assert.equal(x.projects.find((pr) => pr.id === p.a).reading, null);
  });

  test('a minus number left on a Latest or Highest indicator is floored at 0', async () => {
    m.negLatest = await metric('neglatest', { aggregation: 'latest' });
    m.negMax = await metric('negmax', { aggregation: 'max' });
    await entry(p.b, '2026-05-12', { negLatest: 7 });
    // Planted with the sign trigger off, as an old "Removed / lost" left behind would be.
    await su.query('begin');
    await su.query('alter table field_metric_values disable trigger field_metric_values_sign_rules');
    const id = randomUUID();
    await su.query(
      `insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status, client_app_version, status, reviewed_by, reviewed_at)
       values ($1, $2, 'visit', $3, now(), '2026-05-15', 'skipped', 'test', 'approved', $4, now())`,
      [id, p.a, field.id, admin.id],
    );
    await su.query('insert into field_metric_values (report_id, metric_definition_id, value) values ($1, $2, -2), ($1, $3, -2)', [id, m.negLatest, m.negMax]);
    await su.query('alter table field_metric_values enable trigger field_metric_values_sign_rules');
    await su.query('commit');
    assert.equal((await projectResult(p.a, 'negLatest')).value, 0);
    assert.equal((await publicResult('negLatest')).value, 7);
    assert.equal((await projectResult(p.a, 'negMax')).value, 0);
    assert.equal((await publicResult('negMax')).value, 0);
  });

  test('Insights counts no adjustment as an entry, nor its admin as a field worker', async () => {
    const since = new Date(Date.now() - 60 * 60 * 1000);
    const until = new Date(Date.now() + 60 * 60 * 1000);
    const before = await insights.entriesTotal(since, until);
    m.insight = await metric('insight');
    await adjustment(p.a, '2026-05-01', 'insight', 3);
    assert.equal(await insights.entriesTotal(since, until), before);
    const win = { since, until, tz: 'Pacific/Guadalcanal', monthlyBucket: 'day', from: '2026-01-01', to: '2026-01-01' };
    const workers = await insights.fieldWorkers(win);
    assert.equal(workers.find((w) => w.userId === Number(admin.id)), undefined);
  });
});
