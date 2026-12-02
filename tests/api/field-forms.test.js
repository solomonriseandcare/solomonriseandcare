// The redesigned field app's posts (brief §1.4): Entry, Photos and Story forms, the
// project's required indicators checked on the server too (with the offline leniency),
// the due check-in linked automatically (DECISIONS-OVERNIGHT), the 60-photo cap, and
// Fix revisions that keep the stored GPS and check-in links. Posts without `form` (older
// shells) keep the old path: tests/api/field-reports.test.js.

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
const metricId = async (key) => (await db('metric_definitions').where({ key }).first('id')).id;

async function makeProject({ members = [], indicators = [], due = [] } = {}) {
  seq += 1;
  const type = await db('project_types').where({ name: 'School / education' }).first();
  const [project] = await db('projects')
    .insert({
      slug: `forms-test-${seq}`,
      name: `Forms test ${seq}`,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: (await db('provinces').first('id')).id,
      area_label: 'Example area',
      start_date: addDays(today, -90),
      status: 'active',
      is_example: true,
    })
    .returning('id');
  if (members.length) await db('project_assignments').insert(members.map((m) => ({ project_id: project.id, user_id: m.id })));
  let order = 10;
  for (const i of indicators) {
    await db('project_indicators').insert({ project_id: project.id, metric_definition_id: await metricId(i.key), required: i.required ?? false, sort_order: order });
    order += 10;
  }
  const checkins = [];
  if (due.length) {
    const [rule] = await db('project_checkin_rules')
      .insert({ project_id: project.id, name: 'Monthly update', entry_type: 'visit', schedule: 'monthly', start_date: addDays(today, -90) })
      .returning('id');
    for (const offset of due) {
      const [c] = await db('checkins').insert({ rule_id: rule.id, due_date: addDays(today, offset) }).returning('id');
      checkins.push(c.id);
    }
  }
  return { id: project.id, checkins };
}

const field = (cookie) => ({
  post: (url, body) => request.post(url).set('Cookie', cookie).set('X-SRCA-Client', 'field').send(body),
});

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
    appVersion: '2.0.0',
    ...overrides,
  };
}

const linksOf = (reportId) => db('field_report_checkins').where({ report_id: reportId }).orderBy('checkin_id').pluck('checkin_id');

let worker;
let attendance;
let served;
before(async () => {
  await resetRateLimits();
  worker = await signedInCookie(['field']);
  attendance = await metricId('attendance');
  served = await metricId('people_served');
});

describe('Photos form', () => {
  test('a date and photos only: stored as a photos entry, waiting for review', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }] });
    const body = post(p.id, { form: 'photos', entryType: 'photos', photoIds: [randomUUID(), randomUUID()] });
    const res = await field(worker.cookie).post('/api/field/reports', body).expect(201);
    assert.deepEqual(res.body, { id: body.id, status: 'pending_review' });
    const row = await db('field_reports').where({ id: body.id }).first();
    assert.equal(row.entry_type, 'photos');
    assert.equal(row.note, null);
    // Required indicators are the Entry form's, not a Photos post's.
    assert.deepEqual(await linksOf(body.id), []);
  });

  test('refused with a note or numbers, without photos, or without the form', async () => {
    const p = await makeProject({ members: [worker] });
    const f = field(worker.cookie);
    const photo = [randomUUID()];
    let res = await f.post('/api/field/reports', post(p.id, { form: 'photos', entryType: 'photos', photoIds: photo, note: 'Words' })).expect(422);
    assert.equal(res.body.error.code, 'form_mismatch');
    res = await f.post('/api/field/reports', post(p.id, { form: 'photos', entryType: 'photos', photoIds: photo, metrics: { [attendance]: 3 } })).expect(422);
    assert.equal(res.body.error.code, 'form_mismatch');
    res = await f.post('/api/field/reports', post(p.id, { form: 'photos', entryType: 'photos' })).expect(422);
    assert.equal(res.body.error.code, 'photos_needed');
    const { form, ...noForm } = post(p.id, { entryType: 'photos', photoIds: photo });
    res = await f.post('/api/field/reports', noForm).expect(422);
    assert.equal(res.body.error.code, 'form_mismatch');
    res = await f.post('/api/field/reports', post(p.id, { form: 'photos', entryType: 'visit', photoIds: photo })).expect(422);
    assert.equal(res.body.error.code, 'form_mismatch');
  });

  test('up to 60 photos in one entry; 61 is refused', async () => {
    const p = await makeProject({ members: [worker] });
    const many = (n) => Array.from({ length: n }, () => randomUUID());
    await field(worker.cookie).post('/api/field/reports', post(p.id, { form: 'photos', entryType: 'photos', photoIds: many(60) })).expect(201);
    const res = await field(worker.cookie).post('/api/field/reports', post(p.id, { form: 'photos', entryType: 'photos', photoIds: many(61) })).expect(400);
    assert.equal(res.body.error.code, 'invalid_input');
  });
});

describe('Story form', () => {
  test('text, an optional first name and one optional photo; the name is stored, staff only', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }] });
    const body = post(p.id, { form: 'story', entryType: 'story', note: 'Mary now reads to her class.', aboutName: '  Mary ', photoIds: [randomUUID()] });
    await field(worker.cookie).post('/api/field/reports', body).expect(201);
    const row = await db('field_reports').where({ id: body.id }).first();
    assert.equal(row.entry_type, 'story');
    assert.equal(row.about_name, 'Mary');
    assert.equal(row.note, 'Mary now reads to her class.');
    const noName = post(p.id, { form: 'story', entryType: 'story', note: 'A short story.', aboutName: '' });
    await field(worker.cookie).post('/api/field/reports', noName).expect(201);
    assert.equal((await db('field_reports').where({ id: noName.id }).first('about_name')).about_name, null);
  });

  test('refused without text, with numbers, with two photos, and a name outside a story', async () => {
    const p = await makeProject({ members: [worker] });
    const f = field(worker.cookie);
    let res = await f.post('/api/field/reports', post(p.id, { form: 'story', entryType: 'story', note: '   ' })).expect(422);
    assert.equal(res.body.error.code, 'story_text_needed');
    res = await f.post('/api/field/reports', post(p.id, { form: 'story', entryType: 'story', note: 'Text', metrics: { [attendance]: 1 } })).expect(422);
    assert.equal(res.body.error.code, 'form_mismatch');
    res = await f.post('/api/field/reports', post(p.id, { form: 'story', entryType: 'story', note: 'Text', photoIds: [randomUUID(), randomUUID()] })).expect(422);
    assert.equal(res.body.error.code, 'form_mismatch');
    res = await f.post('/api/field/reports', post(p.id, { note: 'A visit', aboutName: 'Mary' })).expect(422);
    assert.equal(res.body.error.code, 'form_mismatch');
    res = await f.post('/api/field/reports', post(p.id, { form: 'story', entryType: 'story', note: 'x', aboutName: 'y'.repeat(61) })).expect(400);
    assert.equal(res.body.error.code, 'invalid_input');
  });
});

describe('Entry form: required indicators (brief §1.4)', () => {
  test('a required indicator without a value is refused, naming it; filled in, the entry is kept', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }, { key: 'people_served' }] });
    const f = field(worker.cookie);
    const res = await f.post('/api/field/reports', post(p.id, { metrics: { [served]: 4 }, note: 'Visited.' })).expect(422);
    assert.equal(res.body.error.code, 'indicators_missing');
    assert.deepEqual(res.body.error.details.metrics, [{ metricId: attendance, label: 'Attendance' }]);
    // An empty box (null) counts as missing.
    await f.post('/api/field/reports', post(p.id, { metrics: { [attendance]: null }, note: 'Visited.' })).expect(422);
    const ok = post(p.id, { metrics: { [attendance]: 18 } });
    await f.post('/api/field/reports', ok).expect(201);
    const values = await db('field_metric_values').where({ report_id: ok.id }).select('metric_definition_id', 'value');
    assert.deepEqual(values.map((v) => [Number(v.metric_definition_id), Number(v.value)]), [[attendance, 18]]);
  });

  test('an indicator made required after the plan the phone showed is forgiven; a retired one never counts', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }] });
    const f = field(worker.cookie);
    const shown = new Date(Date.now() - 60_000).toISOString();
    // The admin made it required a moment ago (after `shown`).
    await db('project_indicators').where({ project_id: p.id }).update({ updated_at: new Date() });
    await f.post('/api/field/reports', post(p.id, { note: 'Saved offline.', planAsOf: shown })).expect(201);
    // Without planAsOf, deviceCreatedAt decides.
    await f.post('/api/field/reports', post(p.id, { note: 'Saved offline.', deviceCreatedAt: shown })).expect(201);
    // A plan shown after the change gets no leniency.
    await f.post('/api/field/reports', post(p.id, { note: 'Saved now.' })).expect(422);

    const q = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }] });
    const [retired] = await db('metric_definitions')
      .insert({ key: `retired_forms_${seq}`, unit: 'things', value_type: 'integer', aggregation: 'sum', period: 'all_time', retired_at: new Date() })
      .returning('id');
    await db('project_indicators').insert({ project_id: q.id, metric_definition_id: retired.id, required: true, sort_order: 1 });
    await f.post('/api/field/reports', post(q.id, { metrics: { [attendance]: 2 } })).expect(201);
  });

  test('an Entry needs something: a number, a note or a photo', async () => {
    const p = await makeProject({ members: [worker] });
    const res = await field(worker.cookie).post('/api/field/reports', post(p.id)).expect(422);
    assert.equal(res.body.error.code, 'empty_post');
    await field(worker.cookie).post('/api/field/reports', post(p.id, { photoIds: [randomUUID()] })).expect(201);
  });

  test('a business Entry is business_metrics; the form refuses a story type', async () => {
    const p = await makeProject({ members: [worker] });
    await field(worker.cookie).post('/api/field/reports', post(p.id, { entryType: 'business_metrics', note: 'Shop open.' })).expect(201);
    const res = await field(worker.cookie).post('/api/field/reports', post(p.id, { entryType: 'story', note: 'x' })).expect(422);
    assert.equal(res.body.error.code, 'form_mismatch');
  });

  test('older shells (no form) keep the old path: indicators are not checked', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }] });
    const { form, ...old } = post(p.id, { note: 'From an older phone.', gps: { status: 'denied' } });
    await field(worker.cookie).post('/api/field/reports', old).expect(201);
  });

  test('not on the team: 403, whatever the form', async () => {
    const p = await makeProject();
    const res = await field(worker.cookie).post('/api/field/reports', post(p.id, { note: 'x' })).expect(403);
    assert.equal(res.body.error.code, 'not_assigned');
  });
});

describe('the due check-in is linked automatically', () => {
  test('an Entry covers the earliest uncovered due or overdue check-in at or before its visit date', async () => {
    const p = await makeProject({ members: [worker], due: [-40, -10, 0, 5] });
    const [old, recent, todayDue, later] = p.checkins;
    const f = field(worker.cookie);
    const first = post(p.id, { note: 'One' });
    await f.post('/api/field/reports', first).expect(201);
    assert.deepEqual(await linksOf(first.id), [old]);
    const second = post(p.id, { note: 'Two' });
    await f.post('/api/field/reports', second).expect(201);
    assert.deepEqual(await linksOf(second.id), [recent]);
    // Visit dated before the next uncovered check-in: nothing to link.
    const backdated = post(p.id, { note: 'Old visit', visitDate: addDays(today, -20) });
    await f.post('/api/field/reports', backdated).expect(201);
    assert.deepEqual(await linksOf(backdated.id), []);
    const third = post(p.id, { note: 'Three' });
    await f.post('/api/field/reports', third).expect(201);
    assert.deepEqual(await linksOf(third.id), [todayDue]);
    // A check-in that is not due yet is never taken.
    const fourth = post(p.id, { note: 'Four' });
    await f.post('/api/field/reports', fourth).expect(201);
    assert.deepEqual(await linksOf(fourth.id), []);
    assert.ok(later);
  });

  test('a To do row may pass its check-in; Photos and Story posts are not linked', async () => {
    const p = await makeProject({ members: [worker], due: [-30, -3] });
    const [old, recent] = p.checkins;
    const f = field(worker.cookie);
    const chosen = post(p.id, { note: 'From To do', checkinIds: [recent] });
    await f.post('/api/field/reports', chosen).expect(201);
    assert.deepEqual(await linksOf(chosen.id), [recent]);
    const photos = post(p.id, { form: 'photos', entryType: 'photos', photoIds: [randomUUID()] });
    await f.post('/api/field/reports', photos).expect(201);
    assert.deepEqual(await linksOf(photos.id), []);
    const story = post(p.id, { form: 'story', entryType: 'story', note: 'A story' });
    await f.post('/api/field/reports', story).expect(201);
    assert.deepEqual(await linksOf(story.id), []);
    const entry = post(p.id, { note: 'Next' });
    await f.post('/api/field/reports', entry).expect(201);
    assert.deepEqual(await linksOf(entry.id), [old]);
  });

  test('entries sent at the same moment take one check-in each, never the same one', async () => {
    const p = await makeProject({ members: [worker], due: [-50, -40, -30] });
    const f = field(worker.cookie);
    const posts = Array.from({ length: 3 }, (_, i) => post(p.id, { note: `Parallel ${i}` }));
    await Promise.all(posts.map((b) => f.post('/api/field/reports', b).expect(201)));
    const links = (await db('field_report_checkins').whereIn('report_id', posts.map((b) => b.id)).pluck('checkin_id')).sort((a, b) => a - b);
    assert.deepEqual(links, [...p.checkins].sort((a, b) => a - b));
  });
});

describe('Fix (a revision from the new app)', () => {
  test('replaces the content, keeps the stored GPS and check-in link, goes back to waiting', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }], due: [-5] });
    const f = field(worker.cookie);
    const original = post(p.id, { metrics: { [attendance]: 10 }, gps: { status: 'captured', lat: -9.43, lon: 159.95, accuracy: 8 } });
    await f.post('/api/field/reports', original).expect(201);
    assert.deepEqual(await linksOf(original.id), [p.checkins[0]]);
    const reviewer = await signedInCookie(['admin']);
    await db('field_reports').where({ id: original.id }).update({ status: 'needs_changes', review_comment: 'Count again.', reviewed_by: reviewer.id, reviewed_at: new Date() });

    const fix = { revisionId: randomUUID(), baseVersion: 1, form: 'entry', entryType: 'visit', visitDate: today, note: 'Recounted.', metrics: { [attendance]: 12 }, checkinIds: [], photoIds: [], appVersion: '2.0.0' };
    let res = await f.post(`/api/field/reports/${original.id}/revisions`, { ...fix, metrics: {} }).expect(422);
    assert.equal(res.body.error.code, 'indicators_missing');
    res = await f.post(`/api/field/reports/${original.id}/revisions`, fix).expect(201);
    assert.equal(res.body.applied, true);
    const row = await db('field_reports').where({ id: original.id }).first();
    assert.equal(row.status, 'pending_review');
    assert.equal(row.version, 2);
    assert.equal(row.gps_status, 'captured');
    assert.equal(Number(row.gps_lat), -9.43);
    assert.equal(row.note, 'Recounted.');
    assert.deepEqual(await linksOf(original.id), [p.checkins[0]]);
    const snap = await db('field_report_revisions').where({ report_id: original.id, version: 2 }).first('snapshot');
    assert.equal(snap.snapshot.gps.status, 'captured');
    assert.deepEqual(snap.snapshot.checkinIds, [p.checkins[0]]);
    assert.equal(snap.snapshot.form, 'entry');
  });

  test('an older shell\'s revision still needs its GPS status', async () => {
    const p = await makeProject({ members: [worker] });
    const original = post(p.id, { note: 'x' });
    await field(worker.cookie).post('/api/field/reports', original).expect(201);
    const res = await field(worker.cookie)
      .post(`/api/field/reports/${original.id}/revisions`, { revisionId: randomUUID(), baseVersion: 1, entryType: 'visit', visitDate: today, note: 'y', appVersion: '1.0.0' })
      .expect(400);
    assert.equal(res.body.error.code, 'invalid_input');
  });

  test('a story Fix keeps "Who is it about?"', async () => {
    const p = await makeProject({ members: [worker] });
    const story = post(p.id, { form: 'story', entryType: 'story', note: 'First', aboutName: 'Rose' });
    await field(worker.cookie).post('/api/field/reports', story).expect(201);
    await field(worker.cookie)
      .post(`/api/field/reports/${story.id}/revisions`, { revisionId: randomUUID(), baseVersion: 1, form: 'story', entryType: 'story', visitDate: today, note: 'Second', aboutName: 'Rosie', appVersion: '2.0.0' })
      .expect(201);
    const row = await db('field_reports').where({ id: story.id }).first('about_name', 'note');
    assert.deepEqual(row, { about_name: 'Rosie', note: 'Second' });
  });
});
