// What workers report, per project (brief 2.3.4): the project page ticks indicators
// with a Required switch, saved to project_indicators in the order shown; Required
// counts only for ticked ones; a removed (retired) indicator is not offered but its
// link stays for the past; "+ Add a new indicator" reuses a same-named one (bringing
// a removed one back) instead of making a duplicate; the field app's read API
// (services/indicators.js) sees exactly what was saved.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). An admin is signed in with signedInCookie() (a session row written
// directly); each test makes its own indicators with metric() and its own project
// through the real + New project page (newProject()), then reads back what was saved
// with the same service the field app's bootstrap uses.
// Why it matters: the indicators ticked here are the number boxes a field worker sees,
// and Required decides whether an entry can be sent without them. Retired indicators
// must stay linked for past entries but never be offered again.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
const { signedInCookie } = await import('../helpers/auth.js');
const { staffToday } = await import('../../src/services/checkins.js');
const { listProjectIndicators, requiredIndicatorIds } = await import('../../src/services/indicators.js');
const { setProjectIndicators } = await import('../../src/services/projects.js');

let admin;
let today;
let refs;
let seq = 0;

// A signed-in staff member plus their CSRF token, read from the session API.
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const form = (url, body) => request.post(url).set('Cookie', admin.cookie).set('X-CSRF-Token', admin.csrf).type('form').send(body);

// A new indicator with a first published version, optionally already retired.
async function metric(label, { retired = false } = {}) {
  seq += 1;
  const [m] = await db('metric_definitions')
    .insert({ key: `ind_${process.pid}_${seq}`, unit: 'things', value_type: 'integer', aggregation: 'sum', period: 'all_time', is_public: false, retired_at: retired ? db.fn.now() : null })
    .returning('id');
  const [v] = await db('metric_definition_versions').insert({ metric_definition_id: m.id, version_no: 1, label, definition_text: '' }).returning('id');
  await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return Number(m.id);
}

// The project page's fields for a new project, valid by default. The *Sent markers say
// the team, indicators and website sections were on the page.
function body(overrides = {}) {
  seq += 1;
  return {
    name: `Indicators ${process.pid}-${seq}`,
    projectTypeId: String(refs.type.id),
    provinceId: String(refs.province.id),
    areaLabel: 'Auki',
    status: 'active',
    startDate: today,
    teamSent: '1',
    indicatorsSent: '1',
    websiteSent: '1',
    ...overrides,
  };
}

// Create a project through + New project; returns its id.
async function newProject(overrides) {
  const res = await form('/admin/projects', body(overrides));
  assert.equal(res.status, 303, res.text?.slice(0, 300));
  return Number(/(\d+)$/.exec(res.headers.location)[1]);
}

before(async () => {
  admin = await session(['admin']);
  today = await staffToday();
  refs = {
    type: await db('project_types').where({ name: 'School / education' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
});

describe('project indicators', () => {
  test('saved in the order shown, Required only for ticked ones, read back by the field API', async () => {
    const a = await metric('Wash stations built');
    const b = await metric('Families reached');
    const c = await metric('Trees planted');
    const id = await newProject({ ind: [String(b), String(a)], req: [String(a), String(c)] });
    const rows = await db('project_indicators').where({ project_id: id }).orderBy('sort_order').select('*');
    assert.deepEqual(rows.map((r) => [Number(r.metric_definition_id), r.required, r.sort_order]), [[b, false, 10], [a, true, 20]]);
    const read = (await listProjectIndicators([id])).get(id);
    assert.deepEqual(read.map((r) => [r.metricId, r.required]), [[b, false], [a, true]]);
    assert.deepEqual(await requiredIndicatorIds(id), [a]);

    const fresh = await db('projects').where({ id }).first();
    const res = await form(`/admin/projects/${id}`, body({ name: fresh.name, ind: [String(c)], req: [], expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(res.status, 303);
    assert.deepEqual((await db('project_indicators').where({ project_id: id }).pluck('metric_definition_id')).map(Number), [c]);
    const audit = await db('audit_log').where({ action: 'project.update', entity_id: String(id) }).orderBy('id', 'desc').first('after');
    assert.deepEqual(audit.after.indicators, [{ metricId: c, required: false }]);
  });

  test('a removed indicator is not offered, cannot be ticked, and keeps its link to the project', async () => {
    const live = await metric('Classrooms repaired');
    const old = await metric('Old count');
    const id = await newProject({ ind: [String(live), String(old)] });
    await db('metric_definitions').where({ id: old }).update({ retired_at: db.fn.now() });
    const page = await request.get(`/admin/projects/${id}`).set('Cookie', admin.cookie).expect(200);
    assert.doesNotMatch(page.text, new RegExp(`id="ind-${old}"`));
    assert.match(page.text, new RegExp(`id="ind-${live}" name="ind" value="${live}" checked`));
    const fresh = await db('projects').where({ id }).first();
    const refused = await form(`/admin/projects/${id}`, body({ name: fresh.name, ind: [String(live), String(old)], expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(refused.status, 422);
    const ok = await form(`/admin/projects/${id}`, body({ name: fresh.name, ind: [String(live)], expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(ok.status, 303);
    const links = (await db('project_indicators').where({ project_id: id }).pluck('metric_definition_id')).map(Number).sort((x, y) => x - y);
    assert.deepEqual(links, [live, old].sort((x, y) => x - y), 'the removed one stays linked for past entries');
    assert.deepEqual((await listProjectIndicators([id])).get(id).map((r) => r.metricId), [live], 'and is no longer asked for');
  });

  test('+ Add a new indicator reuses a same-named one, bringing back a removed one', async () => {
    const existing = await metric('Latrines built');
    const removed = await metric('Boats repaired', { retired: true });
    const id = await newProject({ 'newIndLabel-1': 'latrines BUILT', 'newIndUnit-1': 'latrines', 'newIndLabel-2': 'Boats repaired', 'newIndUnit-2': 'boats', 'newIndReq-2': '1' });
    const rows = await db('project_indicators').where({ project_id: id }).orderBy('sort_order').select('*');
    assert.deepEqual(rows.map((r) => [Number(r.metric_definition_id), r.required]), [[existing, false], [removed, true]]);
    assert.equal((await db('metric_definitions').where({ id: removed }).first()).retired_at, null);
    assert.ok(await db('audit_log').where({ action: 'metric.unretire', entity_id: String(removed) }).first());
  });

  // Julian 2026-12-03: a new indicator says how it counts when it is made.
  test('+ Add a new indicator: How it counts (Active right now = latest; none chosen = running total)', async () => {
    const active = `Stations working ${process.pid}`;
    const total = `Stations installed ${process.pid}`;
    const id = await newProject({ 'newIndLabel-1': active, 'newIndUnit-1': 'stations', 'newIndCount-1': 'active_now', 'newIndLabel-2': total, 'newIndUnit-2': 'stations' });
    const ids = (await db('project_indicators').where({ project_id: id }).orderBy('sort_order').pluck('metric_definition_id')).map(Number);
    const rows = await db('metric_definitions').whereIn('id', ids).select('id', 'aggregation', 'period');
    const by = new Map(rows.map((r) => [Number(r.id), r]));
    assert.equal(by.get(ids[0]).aggregation, 'latest');
    assert.equal(by.get(ids[0]).period, 'all_time');
    assert.equal(by.get(ids[1]).aggregation, 'sum');
    assert.equal(by.get(ids[1]).period, 'all_time');
  });

  test('setProjectIndicators refuses an id that is not an indicator, inside the caller’s transaction', async () => {
    const id = await newProject();
    await assert.rejects(
      db.transaction((trx) => setProjectIndicators(trx, id, [{ metricId: 987654321, required: true }])),
      (err) => err.status === 422 && err.details?.field === 'indicatorIds',
    );
  });
});
