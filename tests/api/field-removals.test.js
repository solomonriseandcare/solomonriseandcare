// "Removed / lost" from Rise OnTheGo, and admin adjustments kept off phones (DECISIONS
// §159). A field worker may send a minus number only for an indicator that allows
// removals (metric_definitions.allows_removals, added up, not a percentage); any other
// minus number is refused with 422 below_zero, the same rule as the database trigger
// field_metric_values_sign_rules. A Fix keeps the same rule. A phone can never send an
// adjustment, and an admin's adjustment never reaches a phone: not in the bootstrap's
// entries or myReports, and not editable through the field API.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in a field worker and an admin (signedInCookie) and adds
// three indicators of its own: "Wash stations" (sum, allows removals), "Water tanks"
// (sum, no removals) and "Repairs %" (a percentage). makeProject() puts all three on a
// project both people are on. Posts go to the real /api/field routes with the
// X-SRCA-Client: field header the app sends.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

let seq = 0;
const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const field = (cookie) => ({
  post: (url, body) => request.post(url).set('Cookie', cookie).set('X-SRCA-Client', 'field').send(body),
  get: (url) => request.get(url).set('Cookie', cookie).set('X-SRCA-Client', 'field'),
});

async function metric(key, { unit = 'stations', aggregation = 'sum', allowsRemovals = false } = {}) {
  const [m] = await db('metric_definitions')
    .insert({ key, unit, value_type: 'integer', aggregation, period: 'all_time', allows_removals: allowsRemovals })
    .returning('id');
  return m.id;
}

async function makeProject(members) {
  seq += 1;
  const type = await db('project_types').where({ name: 'School / education' }).first();
  const [project] = await db('projects')
    .insert({
      slug: `removals-test-${seq}`,
      name: `Removals test ${seq}`,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: (await db('provinces').first('id')).id,
      area_label: 'Example area',
      start_date: addDays(today, -90),
      status: 'active',
      is_example: true,
    })
    .returning('id');
  await db('project_assignments').insert(members.map((m) => ({ project_id: project.id, user_id: m.id })));
  let order = 10;
  for (const id of [wash, tanks, pct]) {
    await db('project_indicators').insert({ project_id: project.id, metric_definition_id: id, required: false, sort_order: order });
    order += 10;
  }
  return project.id;
}

function post(projectId, overrides = {}) {
  return {
    id: randomUUID(),
    projectId,
    form: 'entry',
    entryType: 'visit',
    visitDate: today,
    deviceCreatedAt: new Date().toISOString(),
    note: null,
    checkinIds: [],
    metrics: {},
    gps: { status: 'unavailable' },
    consentIds: [],
    photoIds: [],
    appVersion: '2.2.3',
    ...overrides,
  };
}

const fixOf = (overrides = {}) => ({ revisionId: randomUUID(), baseVersion: 1, form: 'entry', entryType: 'visit', visitDate: today, note: null, checkinIds: [], metrics: {}, photoIds: [], appVersion: '2.2.3', ...overrides });

let worker;
let admin;
let wash;
let tanks;
let pct;
before(async () => {
  await resetRateLimits();
  worker = await signedInCookie(['field']);
  admin = await signedInCookie(['admin', 'field']);
  wash = await metric('wash_stations', { allowsRemovals: true });
  tanks = await metric('water_tanks', { unit: 'tanks' });
  pct = await metric('repairs_done', { unit: '%' });
});

describe('the bootstrap tells the phone which indicators allow removals', () => {
  test('metricDefinitions and each project indicator carry allowsRemovals', async () => {
    const p = await makeProject([worker]);
    const res = await field(worker.cookie).get('/api/field/bootstrap').expect(200);
    const defs = new Map(res.body.metricDefinitions.map((m) => [m.id, m]));
    assert.equal(defs.get(wash).allowsRemovals, true);
    assert.equal(defs.get(tanks).allowsRemovals, false);
    assert.equal(defs.get(pct).allowsRemovals, false);
    const project = res.body.projects.find((x) => x.id === p);
    assert.deepEqual(
      project.indicators.map((i) => [i.metricId, i.allowsRemovals]),
      [
        [wash, true],
        [tanks, false],
        [pct, false],
      ],
    );
  });
});

describe('minus numbers from a phone', () => {
  test('accepted for an indicator that allows removals, and stored as a minus number for review', async () => {
    const p = await makeProject([worker]);
    const body = post(p, { metrics: { [wash]: -2 } });
    await field(worker.cookie).post('/api/field/reports', body).expect(201);
    const row = await db('field_reports').where({ id: body.id }).first('status', 'entry_type');
    assert.deepEqual(row, { status: 'pending_review', entry_type: 'visit' });
    assert.deepEqual(
      (await db('field_metric_values').where({ report_id: body.id }).select('metric_definition_id', 'value')).map((r) => [r.metric_definition_id, Number(r.value)]),
      [[wash, -2]],
    );
  });

  test('refused with a clear 422 for an indicator that does not allow removals, and for a percentage', async () => {
    const p = await makeProject([worker]);
    const f = field(worker.cookie);
    for (const id of [tanks, pct]) {
      const body = post(p, { metrics: { [wash]: 3, [id]: -1 } });
      const res = await f.post('/api/field/reports', body).expect(422);
      assert.equal(res.body.error.code, 'below_zero');
      assert.match(res.body.error.message, /cannot be below 0\.$/);
      assert.deepEqual(res.body.error.details.metrics.map((m) => m.metricId), [id]);
      assert.equal(await db('field_reports').where({ id: body.id }).first(), undefined);
    }
    const named = await f.post('/api/field/reports', post(p, { metrics: { [tanks]: -4 } })).expect(422);
    assert.equal(named.body.error.message, 'water_tanks cannot be below 0.');
  });

  test('the database refuses the same minus number if a route ever let one through', async () => {
    const p = await makeProject([worker]);
    const id = randomUUID();
    await db('field_reports').insert({ id, project_id: p, entry_type: 'visit', submitted_by: worker.id, device_created_at: new Date(), visit_date: today, gps_status: 'unavailable', client_app_version: 'test' });
    await assert.rejects(db('field_metric_values').insert({ report_id: id, metric_definition_id: tanks, value: -1 }), (err) => err.code === '23514');
    await db('field_metric_values').insert({ report_id: id, metric_definition_id: wash, value: -1 });
  });

  test('a phone cannot send an adjustment', async () => {
    const p = await makeProject([admin]);
    const body = post(p, { entryType: 'adjustment', metrics: { [wash]: -2 }, note: 'Counted twice last month.' });
    const res = await field(admin.cookie).post('/api/field/reports', body);
    assert.ok(res.status >= 400 && res.status < 500, `refused (got ${res.status})`);
    assert.equal(await db('field_reports').where({ id: body.id }).first(), undefined);
    const fixRes = await field(admin.cookie).post(`/api/field/reports/${randomUUID()}/revisions`, fixOf({ entryType: 'adjustment' }));
    assert.ok(fixRes.status >= 400 && fixRes.status < 500);
  });
});

describe('a Fix keeps the same rules', () => {
  test('a Fix may mark a number removed where removals are allowed, and not elsewhere', async () => {
    const p = await makeProject([worker]);
    const f = field(worker.cookie);
    const original = post(p, { metrics: { [wash]: 2, [tanks]: 1 } });
    await f.post('/api/field/reports', original).expect(201);
    const bad = await f.post(`/api/field/reports/${original.id}/revisions`, fixOf({ metrics: { [wash]: 2, [tanks]: -1 } })).expect(422);
    assert.equal(bad.body.error.code, 'below_zero');
    const good = await f.post(`/api/field/reports/${original.id}/revisions`, fixOf({ metrics: { [wash]: -2, [tanks]: 1 } }));
    assert.equal(good.status, 201, JSON.stringify(good.body));
    assert.equal(Number((await db('field_metric_values').where({ report_id: original.id, metric_definition_id: wash }).first('value')).value), -2);
    // The bootstrap gives the Fix screen the signed number back.
    const boot = await f.get('/api/field/bootstrap').expect(200);
    const entry = boot.body.entries.find((e) => e.id === original.id);
    assert.equal(entry.numbers.find((n) => n.metricId === wash).value, -2);
  });
});

describe('admin adjustments never reach a phone', () => {
  // An adjustment as the admin lane writes it (DECISIONS §159): reason in note, one
  // number, no GPS, client_app_version 'admin'.
  async function adjustment(projectId, by, status) {
    const id = randomUUID();
    await db('field_reports').insert({
      id,
      project_id: projectId,
      entry_type: 'adjustment',
      submitted_by: by.id,
      device_created_at: new Date(),
      visit_date: today,
      note: 'Two stations were counted twice in March.',
      gps_status: 'skipped',
      client_app_version: 'admin',
      status,
    });
    await db('field_metric_values').insert({ report_id: id, metric_definition_id: wash, value: -2 });
    return id;
  }

  test('not in entries or myReports, for the admin who made it or for a colleague', async () => {
    const p = await makeProject([worker, admin]);
    const pending = await adjustment(p, admin, 'pending_review');
    const done = await adjustment(p, admin, 'approved');
    // An ordinary approved entry on the same project still arrives.
    const ordinary = post(p, { metrics: { [wash]: 1 } });
    await field(worker.cookie).post('/api/field/reports', ordinary).expect(201);
    await db('field_reports').where({ id: ordinary.id }).update({ status: 'approved', reviewed_by: admin.id, reviewed_at: new Date() });
    for (const who of [admin, worker]) {
      const boot = await field(who.cookie).get('/api/field/bootstrap').expect(200);
      const ids = boot.body.entries.map((e) => e.id);
      assert.ok(!ids.includes(pending) && !ids.includes(done), 'no adjustment in entries');
      assert.ok(!boot.body.entries.some((e) => e.entryType === 'adjustment'));
      assert.ok(!boot.body.myReports.some((r) => r.id === pending || r.id === done), 'no adjustment in myReports');
      assert.ok(ids.includes(ordinary.id), 'the ordinary entry arrives');
    }
  });

  test('an adjustment cannot be changed through the field API', async () => {
    const p = await makeProject([admin]);
    const id = await adjustment(p, admin, 'pending_review');
    const res = await field(admin.cookie).post(`/api/field/reports/${id}/revisions`, fixOf({ metrics: { [wash]: -3 } })).expect(422);
    assert.equal(res.body.error.code, 'adjustment_not_editable');
    assert.equal(Number((await db('field_metric_values').where({ report_id: id }).first('value')).value), -2);
  });
});

// The phone's side (public/field/form-rules.js, pure): the draft keeps the signed text in
// its usual value slot, so the outbox and a Fix round-trip it without an IndexedDB change.
const rules = await import('../../public/field/form-rules.js');
describe('the field app\'s rules for "Removed / lost"', () => {
  test('signed text round-trips and only removable indicators take a minus number', () => {
    assert.equal(rules.signedText('2', true), '-2');
    assert.equal(rules.signedText('-2', false), '2');
    assert.equal(rules.signedText('', true), '');
    assert.equal(rules.isRemovedText('-2'), true);
    assert.equal(rules.isRemovedText('−2'), true);
    assert.equal(rules.isRemovedText('2'), false);
    assert.equal(rules.unsignedText('-2'), '2');
    assert.equal(rules.parseValue('-2', { allowsRemovals: true, valueType: 'integer' }), -2);
    assert.ok(Number.isNaN(rules.parseValue('-2', { valueType: 'integer' })));
    const ind = (allowsRemovals) => [{ metricId: 1, label: 'Wash stations', valueType: 'integer', allowsRemovals }];
    assert.deepEqual(rules.entryProblems({ visitDate: today, today, indicators: ind(true), values: { 1: '-2' } }), { metrics: { 1: -2 }, problems: [] });
    assert.deepEqual(rules.entryProblems({ visitDate: today, today, indicators: ind(false), values: { 1: '-2' } }).problems.map((x) => x.key), ['form.badNumber']);
    const defs = [{ id: 1, label: 'Wash stations', allowsRemovals: true }, { id: 2, label: 'Tanks' }];
    assert.deepEqual(rules.indicatorsOf({ indicators: [{ metricId: 1 }, { metricId: 2 }] }, defs).map((i) => i.allowsRemovals), [true, false]);
  });
});
