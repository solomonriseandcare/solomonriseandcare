// The redesigned field app's posts (brief §1.4): Entry and Story forms (field app 2.2.0
// dropped the Photos form; posts older phones queued with it are still accepted), the
// project's required indicators checked on the server too (with the offline leniency),
// the due check-in of the post's own form linked automatically (DECISIONS-OVERNIGHT;
// several check-ins of different types per project, Julian 2026-12-02), the 60-photo cap, and
// Fix revisions that keep the stored GPS and check-in links. Posts without `form` (older
// shells) keep the old path: tests/api/field-reports.test.js.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data) and the real app. The field worker is signed in with signedInCookie(),
// which writes a session row directly (MFA already passed), so each test can post as a
// phone would without the sign-in pages. Every project, indicator list and check-in is
// made by makeProject() below, so each test controls exactly which check-ins are due.
// Posts go to the real /api/field/reports route with the X-SRCA-Client: field header the
// app sends. The main groups prove: what each form (Entry, Story, an older phone's
// Photos) must and may carry; required indicators and the offline leniency (planAsOf);
// which due check-in a post covers on its own; Fix revisions; and that a number the
// project does not count is refused.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const checkinsSvc = await import('../../src/services/checkins.js');

// seq keeps slugs unique. "Today" comes from the database (srca_today(), the
// organization's own time zone), not from the test machine's clock, so due and overdue
// days match what the server decides even when the two clocks are on different dates.
let seq = 0;
const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const metricId = async (key) => (await db('metric_definitions').where({ key }).first('id')).id;

/**
 * A test project. `due`: day offsets of an Entry check-in ("Monthly update"); `photosDue`
 * and `storyDue`: of a Photos check-in (a visit asking for a photo only) and a Story one.
 * checkins, photosCheckins, storyCheckins: their ids in that order.
 */
async function makeProject({ members = [], indicators = [], due = [], photosDue = [], storyDue = [] } = {}) {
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
  const withRule = async (offsets, columns) => {
    const ids = [];
    if (!offsets.length) return ids;
    const [rule] = await db('project_checkin_rules')
      .insert({ project_id: project.id, schedule: 'monthly', start_date: addDays(today, -90), ...columns })
      .returning('id');
    for (const offset of offsets) {
      const [c] = await db('checkins').insert({ rule_id: rule.id, due_date: addDays(today, offset) }).returning('id');
      ids.push(c.id);
    }
    return ids;
  };
  const checkins = await withRule(due, { name: 'Monthly update', entry_type: 'visit' });
  const photosCheckins = await withRule(photosDue, { name: 'Quarterly photos', entry_type: 'visit', photos_required: 1 });
  const storyCheckins = await withRule(storyDue, { name: 'Final story', entry_type: 'story' });
  return { id: project.id, checkins, photosCheckins, storyCheckins };
}

// Requests as the field app makes them. The field API refuses a request without
// X-SRCA-Client: field; the custom header also stands in for a CSRF token, because a
// cross-site page can't set it.
const field = (cookie) => ({
  post: (url, body) => request.post(url).set('Cookie', cookie).set('X-SRCA-Client', 'field').send(body),
  get: (url) => request.get(url).set('Cookie', cookie).set('X-SRCA-Client', 'field'),
});

// A valid Entry post as field app 2.x builds it. The id is the phone's own UUID, which
// makes a resend of the same post idempotent; tests override fields to build each case.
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

// The check-ins a stored entry covers, by id, in a stable order.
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

// R43: field app 2.2.0 merged the Photos form into Entry. Phones still on an older
// version may have Photos posts queued offline, so the server keeps accepting them and
// treats them as Entries.
describe('field app 2.2.0: an Entry with a number, a note or a photo; older phones\' Photos posts (R43)', () => {
  test('a numbers-only Entry and a photo-only Entry (no note, no number) are kept; an empty one is refused', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance' }] });
    const f = field(worker.cookie);
    const numbers = post(p.id, { metrics: { [attendance]: 14 } });
    await f.post('/api/field/reports', numbers).expect(201);
    assert.deepEqual(await db('field_metric_values').where({ report_id: numbers.id }).pluck('metric_definition_id'), [attendance]);
    const photoOnly = post(p.id, { appVersion: '2.2.0', photoIds: [randomUUID(), randomUUID()] });
    const res = await f.post('/api/field/reports', photoOnly).expect(201);
    assert.deepEqual(res.body, { id: photoOnly.id, status: 'pending_review' });
    const row = await db('field_reports').where({ id: photoOnly.id }).first('entry_type', 'note');
    assert.deepEqual(row, { entry_type: 'visit', note: null });
    const empty = await f.post('/api/field/reports', post(p.id, { appVersion: '2.2.0' })).expect(422);
    assert.equal(empty.body.error.code, 'empty_post');
    assert.equal(empty.body.error.message, 'Add a number, a note or a photo.');
  });

  test('an older phone\'s queued Photos post is still accepted (201) and links an Entry check-in', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }], due: [-5] });
    const body = post(p.id, { form: 'photos', entryType: 'photos', appVersion: '2.1.0', photoIds: [randomUUID(), randomUUID()] });
    const res = await field(worker.cookie).post('/api/field/reports', body).expect(201);
    assert.deepEqual(res.body, { id: body.id, status: 'pending_review' });
    const row = await db('field_reports').where({ id: body.id }).first();
    assert.equal(row.entry_type, 'photos', 'stored as it came: a Photos entry');
    assert.equal(row.note, null);
    // Required indicators are the Entry form's, not a Photos post's; it covers the due
    // Entry check-in (no Photos check-in type any more).
    assert.deepEqual(await linksOf(body.id), [p.checkins[0]]);
    // A repeat of it (the phone lost the answer) is acknowledged.
    const again = await field(worker.cookie).post('/api/field/reports', body).expect(200);
    assert.equal(again.body.duplicate, true);
  });

  test('the server\'s Photos rules are unchanged for those posts: a note or numbers, no photo or no form is refused', async () => {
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
    await field(worker.cookie).post('/api/field/reports', post(p.id, { photoIds: many(60) })).expect(201);
    await field(worker.cookie).post('/api/field/reports', post(p.id, { form: 'photos', entryType: 'photos', photoIds: many(60) })).expect(201);
    const res = await field(worker.cookie).post('/api/field/reports', post(p.id, { photoIds: many(61) })).expect(400);
    assert.equal(res.body.error.code, 'invalid_input');
  });

  test('a Fix of an old Photos entry is sent from the Entry form: it becomes a visit and keeps its photos', async () => {
    const p = await makeProject({ members: [worker] });
    const f = field(worker.cookie);
    const photos = [randomUUID(), randomUUID()];
    const original = post(p.id, { form: 'photos', entryType: 'photos', photoIds: photos, appVersion: '2.1.0' });
    await f.post('/api/field/reports', original).expect(201);
    await db('field_reports').where({ id: original.id }).update({ status: 'needs_changes', review_comment: 'Say what these show.' });
    const fix = { revisionId: randomUUID(), baseVersion: 1, form: 'entry', entryType: 'visit', visitDate: today, note: 'The new roof.', checkinIds: [], metrics: {}, photoIds: photos, appVersion: '2.2.0' };
    const res = await f.post(`/api/field/reports/${original.id}/revisions`, fix).expect(201);
    assert.equal(res.body.applied, true);
    assert.deepEqual(await db('field_reports').where({ id: original.id }).first('entry_type', 'note', 'status'), { entry_type: 'visit', note: 'The new roof.', status: 'pending_review' });
    // The form still refuses type photos on an Entry.
    const wrong = { ...fix, revisionId: randomUUID(), baseVersion: 2, entryType: 'photos' };
    const refused = await f.post(`/api/field/reports/${original.id}/revisions`, wrong).expect(422);
    assert.equal(refused.body.error.code, 'form_mismatch');
  });
});

describe('field app 2.2.0: a photos update (photos and no number) on a project with required numbers', () => {
  // Required numbers (attendance, people served); an overdue numbers check-in due first
  // ("Monthly numbers": people served plus its own attendance) and an overdue Photos
  // check-in ("Quarterly photos", a visit asking for one photo) due after it.
  async function photosProject() {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }, { key: 'people_served', required: true }], photosDue: [-3] });
    const [rule] = await db('project_checkin_rules')
      .insert({ project_id: p.id, schedule: 'monthly', start_date: addDays(today, -90), name: 'Monthly numbers', entry_type: 'people_served' })
      .returning('id');
    await db('project_checkin_rule_metrics').insert({ rule_id: rule.id, metric_definition_id: attendance });
    const [c] = await db('checkins').insert({ rule_id: rule.id, due_date: addDays(today, -10) }).returning('id');
    return { ...p, numbersCheckin: c.id };
  }

  test('a photo-only Entry is kept without the required numbers and covers the Photos check-in, not the numbers one', async () => {
    const p = await photosProject();
    const f = field(worker.cookie);
    const photoOnly = post(p.id, { appVersion: '2.2.0', photoIds: [randomUUID()] });
    await f.post('/api/field/reports', photoOnly).expect(201);
    assert.deepEqual(await linksOf(photoOnly.id), [p.photosCheckins[0]]);
    // With a note too it is still a photos update.
    const captioned = post(p.id, { appVersion: '2.2.0', note: 'The new roof.', photoIds: [randomUUID()] });
    await f.post('/api/field/reports', captioned).expect(201);
    assert.deepEqual(await linksOf(captioned.id), [], 'the Photos check-in is taken; the numbers one is never covered without its numbers');
    // A note alone, or one number of the two: kept since §162 (an entry for no check-in
    // is an extra entry, held to no required number), but it covers no check-in, as each
    // one here asks for both numbers.
    const noteOnly = post(p.id, { appVersion: '2.2.0', note: 'Visited.' });
    await f.post('/api/field/reports', noteOnly).expect(201);
    assert.deepEqual(await linksOf(noteOnly.id), []);
    const oneNumber = post(p.id, { appVersion: '2.2.0', metrics: { [attendance]: 5 }, photoIds: [randomUUID()] });
    await f.post('/api/field/reports', oneNumber).expect(201);
    assert.deepEqual(await linksOf(oneNumber.id), []);
    // Linked to the numbers check-in, one number of the two is refused.
    const forNumbers = await f.post('/api/field/reports', post(p.id, { appVersion: '2.2.0', checkinIds: [p.numbersCheckin], metrics: { [attendance]: 5 } })).expect(422);
    assert.deepEqual(forNumbers.body.error.details.metrics.map((m) => m.metricId), [served]);
  });

  test('linked to a check-in that asks for numbers, a photo-only Entry still needs the required numbers', async () => {
    const p = await photosProject();
    const res = await field(worker.cookie)
      .post('/api/field/reports', post(p.id, { appVersion: '2.2.0', checkinIds: [p.numbersCheckin], photoIds: [randomUUID()] }))
      .expect(422);
    assert.equal(res.body.error.code, 'indicators_missing');
    // Linked to the Photos check-in it is kept, and covers it.
    const linked = post(p.id, { appVersion: '2.2.0', checkinIds: [p.photosCheckins[0]], photoIds: [randomUUID()] });
    await field(worker.cookie).post('/api/field/reports', linked).expect(201);
    assert.deepEqual(await linksOf(linked.id), [p.photosCheckins[0]]);
  });

  test('an older phone\'s Photos post covers the Photos check-in, never the numbers one due before it', async () => {
    const p = await photosProject();
    const body = post(p.id, { form: 'photos', entryType: 'photos', appVersion: '2.1.0', photoIds: [randomUUID()] });
    await field(worker.cookie).post('/api/field/reports', body).expect(201);
    assert.deepEqual(await linksOf(body.id), [p.photosCheckins[0]]);
    // With the Photos check-in covered, the next one finds nothing it may cover.
    const next = post(p.id, { form: 'photos', entryType: 'photos', appVersion: '2.1.0', photoIds: [randomUUID()] });
    await field(worker.cookie).post('/api/field/reports', next).expect(201);
    assert.deepEqual(await linksOf(next.id), []);
  });

  test('a Fix of a photo-only Entry keeps it photos only; one of an entry linked to a numbers check-in needs them', async () => {
    const p = await photosProject();
    const f = field(worker.cookie);
    const photos = [randomUUID()];
    const original = post(p.id, { appVersion: '2.2.0', photoIds: photos });
    await f.post('/api/field/reports', original).expect(201);
    await db('field_reports').where({ id: original.id }).update({ status: 'needs_changes', review_comment: 'Which side is this?' });
    const fix = { revisionId: randomUUID(), baseVersion: 1, form: 'entry', entryType: 'visit', visitDate: today, note: 'Roof, from the east.', checkinIds: [], metrics: {}, photoIds: photos, appVersion: '2.2.0' };
    await f.post(`/api/field/reports/${original.id}/revisions`, fix).expect(201);
    // An entry sent with its numbers for "Monthly numbers", fixed to photos alone: refused.
    const numbers = post(p.id, { appVersion: '2.2.0', checkinIds: [p.numbersCheckin], metrics: { [attendance]: 4, [served]: 9 }, photoIds: [randomUUID()] });
    await f.post('/api/field/reports', numbers).expect(201);
    await db('field_reports').where({ id: numbers.id }).update({ status: 'needs_changes', review_comment: 'Check the numbers.' });
    const bare = { ...fix, revisionId: randomUUID(), photoIds: numbers.photoIds };
    const refused = await f.post(`/api/field/reports/${numbers.id}/revisions`, bare).expect(422);
    assert.equal(refused.body.error.code, 'indicators_missing');
  });
});

// A Story is text about one person, with at most one photo. The first name of the person
// it is about is stored for staff only, never shown publicly.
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

// Required indicators are checked on the server too, not only on the phone, for a post
// that covers a check-in. A phone that was offline when an admin made an indicator
// required is forgiven (it sends planAsOf, the time of the plan it showed), so a worker
// never loses an entry made in good faith. An extra entry, for no check-in, is held to
// none of them (DECISIONS §162): see the field app 2.2.4 tests below.
describe('Entry form: required indicators (brief §1.4)', () => {
  test('a required indicator without a value is refused, naming it; filled in, the entry is kept', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }, { key: 'people_served' }], due: [-2] });
    const f = field(worker.cookie);
    const forIt = { checkinIds: [p.checkins[0]] };
    const res = await f.post('/api/field/reports', post(p.id, { ...forIt, metrics: { [served]: 4 }, note: 'Visited.' })).expect(422);
    assert.equal(res.body.error.code, 'indicators_missing');
    assert.deepEqual(res.body.error.details.metrics, [{ metricId: attendance, label: 'Attendance' }]);
    // An empty box (null) counts as missing.
    await f.post('/api/field/reports', post(p.id, { ...forIt, metrics: { [attendance]: null }, note: 'Visited.' })).expect(422);
    const ok = post(p.id, { ...forIt, metrics: { [attendance]: 18 } });
    await f.post('/api/field/reports', ok).expect(201);
    const values = await db('field_metric_values').where({ report_id: ok.id }).select('metric_definition_id', 'value');
    assert.deepEqual(values.map((v) => [Number(v.metric_definition_id), Number(v.value)]), [[attendance, 18]]);
    assert.deepEqual(await linksOf(ok.id), [p.checkins[0]]);
  });

  test('an indicator made required after the plan the phone showed is forgiven; a retired one never counts', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }], due: [-3, -2, -1] });
    const f = field(worker.cookie);
    const shown = new Date(Date.now() - 60_000).toISOString();
    // The admin made it required a moment ago (after `shown`).
    await db('project_indicators').where({ project_id: p.id }).update({ updated_at: new Date() });
    await f.post('/api/field/reports', post(p.id, { checkinIds: [p.checkins[0]], note: 'Saved offline.', planAsOf: shown })).expect(201);
    // Without planAsOf, deviceCreatedAt decides.
    await f.post('/api/field/reports', post(p.id, { checkinIds: [p.checkins[1]], note: 'Saved offline.', deviceCreatedAt: shown })).expect(201);
    // A plan shown after the change gets no leniency.
    await f.post('/api/field/reports', post(p.id, { checkinIds: [p.checkins[2]], note: 'Saved now.' })).expect(422);

    const q = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }], due: [-1] });
    const [retired] = await db('metric_definitions')
      .insert({ key: `retired_forms_${seq}`, unit: 'things', value_type: 'integer', aggregation: 'sum', period: 'all_time', retired_at: new Date() })
      .returning('id');
    await db('project_indicators').insert({ project_id: q.id, metric_definition_id: retired.id, required: true, sort_order: 1 });
    await f.post('/api/field/reports', post(q.id, { checkinIds: [q.checkins[0]], metrics: { [attendance]: 2 } })).expect(201);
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

// The worker does not have to tick a check-in: a post covers the earliest due one of its
// own form on its own. These tests pin down which check-in that is, and that two posts
// arriving together never cover the same one.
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

  test('a To do row may pass its check-in; a Story never takes an Entry check-in; an older phone\'s Photos post links as an Entry', async () => {
    const p = await makeProject({ members: [worker], due: [-30, -3] });
    const [old, recent] = p.checkins;
    const f = field(worker.cookie);
    const chosen = post(p.id, { note: 'From To do', checkinIds: [recent] });
    await f.post('/api/field/reports', chosen).expect(201);
    assert.deepEqual(await linksOf(chosen.id), [recent]);
    const story = post(p.id, { form: 'story', entryType: 'story', note: 'A story' });
    await f.post('/api/field/reports', story).expect(201);
    assert.deepEqual(await linksOf(story.id), []);
    const photos = post(p.id, { form: 'photos', entryType: 'photos', photoIds: [randomUUID()] });
    await f.post('/api/field/reports', photos).expect(201);
    assert.deepEqual(await linksOf(photos.id), [old]);
    const entry = post(p.id, { note: 'Next' });
    await f.post('/api/field/reports', entry).expect(201);
    assert.deepEqual(await linksOf(entry.id), []);
  });

  test('an unlinked post covers only a check-in whose photos it gives; a Photos check-in is an Entry one (FE §1.3 point 9)', async () => {
    // "Quarterly photos" (a visit asking for a photo) and "Monthly update" (nothing) are
    // both Entry check-ins in 2.2.0.
    const p = await makeProject({ members: [worker], due: [-6], photosDue: [-20, -1, 4], storyDue: [-3] });
    const f = field(worker.cookie);
    const words = post(p.id, { note: 'A visit, no photo' });
    await f.post('/api/field/reports', words).expect(201);
    assert.deepEqual(await linksOf(words.id), [p.checkins[0]], 'not the older photos one it gives no photo for');
    const withPhoto = post(p.id, { note: 'A visit with a photo', photoIds: [randomUUID()] });
    await f.post('/api/field/reports', withPhoto).expect(201);
    assert.deepEqual(await linksOf(withPhoto.id), [p.photosCheckins[0]], 'the earliest one whose photo it gives');
    const oldPhotos = post(p.id, { form: 'photos', entryType: 'photos', photoIds: [randomUUID()] });
    await f.post('/api/field/reports', oldPhotos).expect(201);
    assert.deepEqual(await linksOf(oldPhotos.id), [p.photosCheckins[1]], 'an older phone\'s Photos post, as an Entry');
    const later = post(p.id, { photoIds: [randomUUID()] });
    await f.post('/api/field/reports', later).expect(201);
    assert.deepEqual(await linksOf(later.id), [], 'one not due yet is never taken');
    const story = post(p.id, { form: 'story', entryType: 'story', note: 'Rose learned to read.' });
    await f.post('/api/field/reports', story).expect(201);
    assert.deepEqual(await linksOf(story.id), [p.storyCheckins[0]]);
    const words2 = post(p.id, { note: 'Another visit' });
    await f.post('/api/field/reports', words2).expect(201);
    assert.deepEqual(await linksOf(words2.id), [], 'nothing left it can cover');
  });

  test('a Fix without a link covers the open check-in of its form', async () => {
    const p = await makeProject({ members: [worker], photosDue: [-2] });
    const f = field(worker.cookie);
    // Sent while the check-in was skipped: no link.
    await db('checkins').whereIn('id', p.photosCheckins).update({ skipped_at: new Date(), skipped_reason: 'Not yet', skipped_by: worker.id });
    const original = post(p.id, { form: 'photos', entryType: 'photos', photoIds: [randomUUID()] });
    await f.post('/api/field/reports', original).expect(201);
    assert.deepEqual(await linksOf(original.id), []);
    await db('checkins').whereIn('id', p.photosCheckins).update({ skipped_at: null, skipped_reason: null, skipped_by: null });
    const fix = { revisionId: randomUUID(), baseVersion: 1, form: 'photos', entryType: 'photos', visitDate: today, checkinIds: [], photoIds: [randomUUID()], appVersion: '2.0.0' };
    await f.post(`/api/field/reports/${original.id}/revisions`, fix).expect(201);
    assert.deepEqual(await linksOf(original.id), [p.photosCheckins[0]]);
  });

  test('entries sent at the same moment take one check-in each, never the same one', async () => {
    const p = await makeProject({ members: [worker], due: [-50, -40, -30] });
    const f = field(worker.cookie);
    const posts = Array.from({ length: 3 }, (_, i) => post(p.id, { note: `Parallel ${i}` }));
    await Promise.all(posts.map((b) => f.post('/api/field/reports', b).expect(201)));
    const links = (await db('field_report_checkins').whereIn('report_id', posts.map((b) => b.id)).pluck('checkin_id')).sort((a, b) => a - b);
    assert.deepEqual(links, [...p.checkins].sort((a, b) => a - b));
  });

  test('an admin not on the field team covers none of its check-ins (DECISIONS §98)', async () => {
    const p = await makeProject({ members: [worker], due: [-3] });
    const admin = await signedInCookie(['admin']);
    const entry = post(p.id, { note: 'Admin visit' });
    await field(admin.cookie).post('/api/field/reports', entry).expect(201);
    assert.deepEqual(await linksOf(entry.id), [], 'no automatic link');
    // A ticked check-in of that team is dropped too, the post still arrives.
    const ticked = post(p.id, { note: 'Admin ticks', checkinIds: [p.checkins[0]] });
    await field(admin.cookie).post('/api/field/reports', ticked).expect(201);
    assert.deepEqual(await linksOf(ticked.id), []);
    // The team still owes it: the worker's next entry takes it.
    const mine = post(p.id, { note: 'Worker visit' });
    await field(worker.cookie).post('/api/field/reports', mine).expect(201);
    assert.deepEqual(await linksOf(mine.id), [p.checkins[0]]);
  });
});

// field app 2.1.1 added an × on the form that means "this entry is not for the due
// check-in". The post then carries noAutoLink: true and must stay unlinked, so the
// check-in is still owed.
describe('the form\'s × means "not for this check-in" (noAutoLink, field app 2.1.1)', () => {
  test('a post sent after the × is linked to no check-in; the next one without it takes the due one', async () => {
    const p = await makeProject({ members: [worker], due: [-5], photosDue: [-4], storyDue: [-3] });
    const f = field(worker.cookie);
    const declined = post(p.id, { note: 'Not the monthly update', noAutoLink: true });
    await f.post('/api/field/reports', declined).expect(201);
    assert.deepEqual(await linksOf(declined.id), [], 'not linked to Monthly update');
    for (const [form, extra] of [['photos', { photoIds: [randomUUID()] }], ['story', { note: 'A story' }]]) {
      const other = post(p.id, { form, entryType: form, noAutoLink: true, ...extra });
      await f.post('/api/field/reports', other).expect(201);
      assert.deepEqual(await linksOf(other.id), [], `${form}: not linked either`);
    }
    // The check-ins are still open: the next posts without the × take them.
    const next = post(p.id, { note: 'The monthly update' });
    await f.post('/api/field/reports', next).expect(201);
    assert.deepEqual(await linksOf(next.id), p.checkins);
    const photos = post(p.id, { form: 'photos', entryType: 'photos', photoIds: [randomUUID()] });
    await f.post('/api/field/reports', photos).expect(201);
    assert.deepEqual(await linksOf(photos.id), p.photosCheckins);
  });

  test('a check-in the post ticks is still linked; a Fix with noAutoLink is not linked either', async () => {
    const p = await makeProject({ members: [worker], due: [-5, -2] });
    const f = field(worker.cookie);
    const ticked = post(p.id, { note: 'From a 1.0 draft', checkinIds: [p.checkins[1]], noAutoLink: true });
    await f.post('/api/field/reports', ticked).expect(201);
    assert.deepEqual(await linksOf(ticked.id), [p.checkins[1]]);
    // A ticked check-in that is gone leaves the post without a link, never another one.
    const gone = post(p.id, { note: 'Its check-in was removed', checkinIds: [2_000_000_000], noAutoLink: true });
    await f.post('/api/field/reports', gone).expect(201);
    assert.deepEqual(await linksOf(gone.id), []);
    // Fix of a post sent after the ×: still linked to nothing.
    const declined = post(p.id, { note: 'Not for it', noAutoLink: true });
    await f.post('/api/field/reports', declined).expect(201);
    const fix = { revisionId: randomUUID(), baseVersion: 1, form: 'entry', entryType: 'visit', visitDate: today, note: 'Fixed', checkinIds: [], photoIds: [], appVersion: '2.1.1', noAutoLink: true };
    await f.post(`/api/field/reports/${declined.id}/revisions`, fix).expect(201);
    assert.deepEqual(await linksOf(declined.id), []);
    // Without it (an older shell's Fix) it is linked, as before.
    await f.post(`/api/field/reports/${declined.id}/revisions`, { ...fix, revisionId: randomUUID(), baseVersion: 2, noAutoLink: undefined }).expect(201);
    assert.deepEqual(await linksOf(declined.id), [p.checkins[0]]);
  });

  test('every older payload shape is still accepted, and links as before; noAutoLink must be true or false', async () => {
    const p = await makeProject({ members: [worker], due: [-9, -6, -3] });
    const f = field(worker.cookie);
    // Production's 1.0.0-p9.2 (5bd0a58 reportBody): no form, no noAutoLink; it ticks.
    const v1 = { id: randomUUID(), projectId: p.id, entryType: 'visit', visitDate: today, deviceCreatedAt: new Date().toISOString(), note: 'Old app', checkinIds: [p.checkins[2]], metrics: {}, gps: { status: 'denied', lat: null, lon: null, accuracy: null }, consentIds: [], photoIds: [], planAsOf: null, appVersion: '1.0.0-p9.2' };
    await f.post('/api/field/reports', v1).expect(201);
    assert.deepEqual(await linksOf(v1.id), [p.checkins[2]]);
    // Older still: no photoIds, no planAsOf. Never linked automatically (no form).
    const { photoIds: _p, planAsOf: _a, ...v0 } = { ...v1, id: randomUUID(), checkinIds: [], appVersion: '1.0.0' };
    await f.post('/api/field/reports', v0).expect(201);
    assert.deepEqual(await linksOf(v0.id), []);
    // 2.0.x and 2.1.0: a form, no noAutoLink: linked to the earliest due one.
    for (const appVersion of ['2.0.3', '2.1.0']) {
      const body = post(p.id, { note: appVersion, appVersion, planAsOf: new Date().toISOString() });
      await f.post('/api/field/reports', body).expect(201);
      assert.equal((await linksOf(body.id)).length, 1, appVersion);
    }
    // noAutoLink: false is the same as leaving it out.
    const no = post(p.id, { note: 'false', noAutoLink: false });
    await f.post('/api/field/reports', no).expect(201);
    assert.deepEqual(await linksOf(no.id), [], 'the last one was taken by 2.1.0');
    const bad = await f.post('/api/field/reports', post(p.id, { note: 'x', noAutoLink: 'yes' })).expect(400);
    assert.equal(bad.body.error.code, 'invalid_input');
  });
});

// Fix is the worker's answer to "sent back for changes". The revision replaces the
// content but keeps the GPS reading and check-in link of the first post, and the entry
// goes back to waiting for review.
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

// FP-6: a post may only carry numbers the project (or the ticked check-in) counts, so a
// crafted or stale post can't add numbers to an indicator the project never tracks.
describe('final sweep: numbers that belong to the project (FP-6)', () => {
  test('a number the project does not count is refused; a ticked check-in\'s, the entry\'s own on a Fix and one taken off since the plan was shown are kept', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance' }], due: [-3] });
    const f = field(worker.cookie);
    const stray = (await db('metric_definitions')
      .whereNull('retired_at')
      .whereNotIn('id', [attendance])
      .whereNotIn('id', db('project_indicators').where({ project_id: p.id }).select('metric_definition_id'))
      .orderBy('id')
      .first('id')).id;

    // Not one of the project's indicators: refused, naming it, and nothing is stored.
    const bad = post(p.id, { metrics: { [attendance]: 4, [stray]: 900 } });
    let res = await f.post('/api/field/reports', bad).expect(422);
    assert.equal(res.body.error.code, 'indicator_not_on_project');
    assert.deepEqual(res.body.error.details.metricIds, [stray]);
    assert.equal(await db('field_reports').where({ id: bad.id }).first('id'), undefined);

    // The ticked check-in asks for it (its rule's own number): kept.
    const [rule] = await db('checkins').where({ id: p.checkins[0] }).select('rule_id');
    await db('project_checkin_rule_metrics').insert({ rule_id: rule.rule_id, metric_definition_id: stray });
    const ticked = post(p.id, { metrics: { [stray]: 3 }, checkinIds: [p.checkins[0]] });
    await f.post('/api/field/reports', ticked).expect(201);

    // A Fix keeps a number the entry already holds, even off the project.
    const q = await makeProject({ members: [worker], indicators: [{ key: 'attendance' }] });
    const original = post(q.id, { metrics: { [attendance]: 2 } });
    await f.post('/api/field/reports', original).expect(201);
    await db('field_metric_values').insert({ report_id: original.id, metric_definition_id: stray, value: 7 });
    const fix = { revisionId: randomUUID(), baseVersion: 1, form: 'entry', entryType: 'visit', visitDate: today, note: 'Fixed', metrics: { [attendance]: 2, [stray]: 8 }, checkinIds: [], photoIds: [], appVersion: '2.0.0' };
    await f.post(`/api/field/reports/${original.id}/revisions`, fix).expect(201);
    // A Fix may not add a new stray number.
    const other = (await db('metric_definitions').whereNull('retired_at').whereNotIn('id', [attendance, stray]).orderBy('id').first('id')).id;
    res = await f.post(`/api/field/reports/${original.id}/revisions`, { ...fix, revisionId: randomUUID(), baseVersion: 2, metrics: { [attendance]: 2, [other]: 1 } }).expect(422);
    assert.equal(res.body.error.code, 'indicator_not_on_project');

    // Taken off the project after the phone drew the form (the project page's audit
    // row): forgiven for a phone that showed the earlier plan, not for a newer one.
    const shown = new Date(Date.now() - 60_000).toISOString();
    await db('audit_log').insert({
      actor_user_id: worker.id,
      action: 'project.update',
      entity_type: 'project',
      entity_id: String(q.id),
      before: JSON.stringify({ indicators: [{ metricId: attendance, required: false }, { metricId: other, required: false }] }),
      after: JSON.stringify({ indicators: [{ metricId: attendance, required: false }] }),
    });
    await f.post('/api/field/reports', post(q.id, { metrics: { [other]: 5 }, planAsOf: shown })).expect(201);
    res = await f.post('/api/field/reports', post(q.id, { metrics: { [other]: 5 }, planAsOf: new Date().toISOString() })).expect(422);
    assert.equal(res.body.error.code, 'indicator_not_on_project');
  });
});

// The offline case for check-in numbers: the phone drew the form from a plan, then an
// admin changed the check-in before the post arrived. The worker's numbers are kept when
// the plan they saw asked for them, and refused only when no plan the phone could have
// shown asked for them.
describe('numbers of a check-in that changed while the phone was offline', () => {
  // planAsOf is the server's clock (bootstrap serverTime) and the changes are stamped by
  // the database's (created_at, audit_log.at). A database in Docker can run some
  // milliseconds apart from the host, so each step waits until it is clearly on its
  // side of the plan on both clocks, rather than for a fixed time.
  const dbClock = async () => Date.parse((await db.raw('select clock_timestamp() as t')).rows[0].t.toISOString());
  const pause = () => new Promise((r) => setTimeout(r, 5));
  const serverClockPast = async (ms) => {
    while (Date.now() <= ms + 5) await pause();
  };
  const dbClockPast = async (ms) => {
    while ((await dbClock()) <= ms + 5) await pause();
  };
  // A School project whose only number is the one its check-in asks for (Attendance, not
  // one of the project's indicators): the Entry form shows its box while linked. The
  // phone downloads the plan, the worker fills the form offline, then the admin changes
  // the check-in before the post arrives.
  async function offlinePost(change) {
    const p = await makeProject({ members: [worker] });
    await db('projects').where({ id: p.id }).update({ start_date: addDays(today, -40) });
    const { rule } = await checkinsSvc.createProjectRule(p.id, { name: 'Weekly check-in', entryType: 'visit', schedule: 'weekly', firstDueOffsetDays: 0, metricIds: [attendance] }, { user: { id: null } });
    await checkinsSvc.generateForProject(p.id, { backfill: true });
    await serverClockPast(await dbClock());
    const boot = await field(worker.cookie).get('/api/field/bootstrap').expect(200);
    const shown = boot.body.projects.find((x) => x.id === p.id);
    assert.deepEqual(shown.indicators, []);
    const upcoming = shown.checkins.find((c) => c.state === 'upcoming');
    assert.deepEqual(upcoming.metricIds, [attendance]);
    const body = post(p.id, { note: 'Visit', checkinIds: [upcoming.id], metrics: { [attendance]: 25 }, planAsOf: boot.body.serverTime, appVersion: '2.1.1' });
    await dbClockPast(Date.parse(boot.body.serverTime));
    await db.transaction((trx) => change({ trx, p, rule, upcoming }));
    return { p, rule, upcoming, body };
  }
  const saveRow = (trx, p, row) => checkinsSvc.saveProjectCheckins(trx, p.id, [{ n: 1, ...row }], { user: { id: null } });

  test('the check-in was removed: its number is kept, not refused for good', async () => {
    const { upcoming, body } = await offlinePost(({ trx, p, rule }) => saveRow(trx, p, { id: rule.id, remove: true }));
    assert.equal(await db('checkins').where({ id: upcoming.id }).first('id'), undefined, 'the check-in is gone');
    await field(worker.cookie).post('/api/field/reports', body).expect(201);
    const stored = await db('field_metric_values').where({ report_id: body.id }).select('metric_definition_id', 'value');
    assert.deepEqual(stored.map((m) => [Number(m.metric_definition_id), Number(m.value)]), [[attendance, 25]]);
  });

  // R21 (integration): the project page has no Photos type any more (an Entry check-in
  // that asks for photos), so an Entry check-in keeps its numbers across a Save; the
  // change that leaves it without the number is the check-in's own numbers being cleared.
  test('it no longer asks for the number: the number is kept and so is the link', async () => {
    const { upcoming, body } = await offlinePost(({ trx, rule }) => checkinsSvc.updateProjectRule(rule.id, { metricIds: [] }, { trx, user: { id: null } }));
    assert.ok(await db('checkins').where({ id: upcoming.id }).first('id'), 'the check-in is still there');
    await field(worker.cookie).post('/api/field/reports', body).expect(201);
    assert.deepEqual(await linksOf(body.id), [upcoming.id]);
  });

  test('the project was paused: the number is kept', async () => {
    const { upcoming, body } = await offlinePost(async ({ trx, p }) => {
      await trx('projects').where({ id: p.id }).update({ status: 'paused' });
      await checkinsSvc.rescheduleProject(trx, p.id);
    });
    assert.equal(await db('checkins').where({ id: upcoming.id }).first('id'), undefined);
    await field(worker.cookie).post('/api/field/reports', body).expect(201);
  });

  test('still refused: a number none of the project\'s check-ins asked for then, or one the phone showed a newer plan for', async () => {
    const stray = (await db('metric_definitions').whereNull('retired_at').whereNot('id', attendance).orderBy('id').first('id')).id;
    // Asked for only after the phone's plan, then the check-in removed. The edit kept its
    // past check-ins on an earlier, inactive copy of the rule (out of the plan, still
    // asking for Attendance), and the removal then deleted the rule itself.
    const { p, rule, body } = await offlinePost(async ({ trx, p: q, rule: r }) => {
      await checkinsSvc.updateProjectRule(r.id, { metricIds: [attendance, stray] }, { trx, user: { id: null } });
      await saveRow(trx, q, { id: r.id, remove: true });
    });
    assert.equal(await db('project_checkin_rules').where({ id: rule.id }).first('id'), undefined);
    const earlier = await db('project_checkin_rules').where({ project_id: p.id, is_active: false }).first('id');
    assert.deepEqual((await db('project_checkin_rule_metrics').where({ rule_id: earlier.id }).pluck('metric_definition_id')).map(Number), [attendance]);
    let res = await field(worker.cookie).post('/api/field/reports', { ...body, metrics: { [attendance]: 25, [stray]: 3 } }).expect(422);
    assert.equal(res.body.error.code, 'indicator_not_on_project');
    assert.deepEqual(res.body.error.details.metricIds, [stray]);
    // A phone that showed a plan from after the removal (a sync while the form stayed
    // open, and the post sent with that newer plan) is not forgiven the removed
    // check-in's own number: the check-in was out of that plan. The phone sends the plan
    // the form was drawn with (screens-forms.js savePost), which is. (The database's
    // clock, which stamped the removal: the test's own may run a little behind it.)
    const afterRemoval = (await db.raw('select clock_timestamp() as t')).rows[0].t.toISOString();
    res = await field(worker.cookie).post('/api/field/reports', { ...body, id: randomUUID(), metrics: { [attendance]: 25 }, planAsOf: afterRemoval }).expect(422);
    assert.deepEqual(res.body.error.details.metricIds, [attendance]);
    await field(worker.cookie).post('/api/field/reports', { ...body, id: randomUUID(), metrics: { [attendance]: 25 } }).expect(201);
    // Nor, with any planAsOf, a number the check-in never asked for.
    const other = (await db('metric_definitions').whereNull('retired_at').whereNotIn('id', [attendance, stray]).orderBy('id').first('id')).id;
    res = await field(worker.cookie).post('/api/field/reports', { ...body, id: randomUUID(), metrics: { [other]: 1 } }).expect(422);
    assert.deepEqual(res.body.error.details.metricIds, [other]);
    // And a ticked check-in that changed elsewhere does not open the catalogue either.
    const q2 = await makeProject({ members: [worker], due: [-2] });
    res = await field(worker.cookie).post('/api/field/reports', post(q2.id, { checkinIds: [2_000_000_001], metrics: { [stray]: 1 }, planAsOf: new Date(Date.now() - 3_600_000).toISOString() })).expect(422);
    assert.deepEqual(res.body.error.details.metricIds, [stray]);
    assert.ok(p);
  });

  test('still refused, with a made-up check-in id: the numbers of a check-in added after the phone\'s plan', async () => {
    const sys = { user: { id: null } };
    const [later, gone] = (await db('metric_definitions').whereNull('retired_at').whereNot('id', attendance).orderBy('id').limit(2).pluck('id')).map(Number);
    const p = await makeProject({ members: [worker] });
    // The phone's plan, on the database's clock (which stamps the changes below).
    const planAsOf = (await db.raw('select clock_timestamp() as t')).rows[0].t.toISOString();
    await new Promise((r) => setTimeout(r, 20));
    // Added after the plan, then renamed (a change since, audited with the rule before it).
    const { rule: renamed } = await checkinsSvc.createProjectRule(p.id, { name: 'New check', entryType: 'visit', schedule: 'monthly', firstDueOffsetDays: 90, metricIds: [later] }, sys);
    await checkinsSvc.updateProjectRule(renamed.id, { name: 'New check renamed' }, sys);
    // Added after the plan and removed again before anyone sent it: deleted outright.
    const { rule: removed } = await checkinsSvc.createProjectRule(p.id, { name: 'Later', entryType: 'visit', schedule: 'once', firstDueOffsetDays: 120, metricIds: [gone] }, sys);
    await checkinsSvc.deleteProjectRule(removed.id, sys);
    assert.equal(await db('project_checkin_rules').where({ id: removed.id }).first('id'), undefined, 'the rule is gone');
    for (const m of [later, gone]) {
      const res = await field(worker.cookie)
        .post('/api/field/reports', post(p.id, { checkinIds: [2_000_000_002], metrics: { [m]: 1 }, planAsOf, appVersion: '2.1.1' }))
        .expect(422);
      assert.deepEqual(res.body.error.details.metricIds, [m]);
    }
  });
});

// FP-4: a Fix may drop photos the worker took off the entry, but never ones already
// approved, and an older shell (which only sends new photos) takes nothing off.
describe('final sweep: Fix can take photos off an entry (FP-4)', () => {
  async function photoOf(reportId, { by = worker, review = 'pending', minutesAgo = 5 } = {}) {
    const [m] = await db('media')
      .insert({
        kind: 'field_photo',
        mime_type: 'image/jpeg',
        width: 320,
        height: 240,
        byte_size: 1000,
        sha256: randomUUID().replace(/-/g, '').padEnd(64, '0'),
        report_id: reportId,
        uploaded_by: by.id,
        review_status: review,
        created_at: new Date(Date.now() - minutesAgo * 60_000),
      })
      .returning('id');
    return m.id;
  }
  const liveOf = (reportId) => db('media').where({ report_id: reportId }).whereNull('deleted_at').orderBy('id').pluck('id');

  test('a Story fixed with a new photo drops its old waiting one; approved and newer photos stay; older shells take nothing off', async () => {
    const p = await makeProject({ members: [worker] });
    const f = field(worker.cookie);
    const story = post(p.id, { form: 'story', entryType: 'story', note: 'A blurry photo.', photoIds: [randomUUID()] });
    await f.post('/api/field/reports', story).expect(201);
    const blurry = await photoOf(story.id);
    const approved = await photoOf(story.id, { review: 'approved' });
    const arrivedLater = await photoOf(story.id, { minutesAgo: 0 });
    const shown = new Date(Date.now() - 60_000).toISOString();
    const fresh = randomUUID();
    const fix = { revisionId: randomUUID(), baseVersion: 1, form: 'story', entryType: 'story', visitDate: today, note: 'A clear photo.', photoIds: [fresh], planAsOf: shown, appVersion: '2.0.0' };
    await f.post(`/api/field/reports/${story.id}/revisions`, fix).expect(201);
    const live = await liveOf(story.id);
    assert.ok(!live.includes(blurry), 'the waiting photo the Fix left out is taken off');
    assert.ok(live.includes(approved), 'an approved photo is never taken off');
    assert.ok(live.includes(arrivedLater), 'a photo the phone could not know about stays');
    assert.ok((await db('media').where({ id: blurry }).first('deleted_at')).deleted_at, 'soft-deleted, kept for the record');

    // An older shell's revision (no form) sends only its new photos: nothing is taken off.
    const old = post(p.id, { note: 'Old shell', photoIds: [randomUUID()] });
    await f.post('/api/field/reports', old).expect(201);
    const kept = await photoOf(old.id);
    await f
      .post(`/api/field/reports/${old.id}/revisions`, { revisionId: randomUUID(), baseVersion: 1, entryType: 'visit', visitDate: today, note: 'y', gps: { status: 'skipped' }, photoIds: [], planAsOf: shown, appVersion: '1.0.0' })
      .expect(201);
    assert.deepEqual(await liveOf(old.id), [kept]);
  });

  test('the bootstrap leaves rejected photos out and names the approved ones of own entries', async () => {
    const p = await makeProject({ members: [worker] });
    const entry = post(p.id, { note: 'With photos', photoIds: [randomUUID()] });
    await field(worker.cookie).post('/api/field/reports', entry).expect(201);
    const waiting = await photoOf(entry.id);
    const approved = await photoOf(entry.id, { review: 'approved' });
    const rejected = await photoOf(entry.id, { review: 'rejected' });
    const res = await request.get('/api/field/bootstrap').set('Cookie', worker.cookie).set('X-SRCA-Client', 'field').expect(200);
    const e = res.body.entries.find((x) => x.id === entry.id);
    assert.deepEqual([...e.photoIds].sort(), [waiting, approved].sort());
    assert.ok(!e.photoIds.includes(rejected));
    assert.deepEqual(e.approvedPhotoIds, [approved]);
  });
});

// Per-check-in indicators (2026-12-03): a check-in may ask for only some of the
// project's indicators (project_checkin_rule_metrics). A post for it is held to the
// required ones among those; one without a check-in, or for a check-in with no list,
// to all of the project's required ones, as before.
describe('per-check-in indicators', () => {
  async function narrowProject() {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }, { key: 'people_served', required: true }], due: [-2] });
    const [rule] = await db('project_checkin_rules')
      .insert({ project_id: p.id, schedule: 'monthly', start_date: addDays(today, -90), name: 'Attendance only', entry_type: 'visit' })
      .returning('id');
    await db('project_checkin_rule_metrics').insert({ rule_id: rule.id, metric_definition_id: attendance });
    const [c] = await db('checkins').insert({ rule_id: rule.id, due_date: addDays(today, -5) }).returning('id');
    return { ...p, narrowCheckin: c.id };
  }

  test('the bootstrap sends each check-in its own list (empty = all of the project\'s)', async () => {
    const p = await narrowProject();
    const boot = await field(worker.cookie).get('/api/field/bootstrap').expect(200);
    const list = boot.body.projects.find((x) => x.id === p.id).checkins;
    assert.deepEqual(list.find((c) => c.id === p.narrowCheckin).indicatorIds, [attendance]);
    assert.deepEqual(list.find((c) => c.id === p.checkins[0]).indicatorIds, []);
  });

  test('for that check-in, only its required indicators are needed; for another, all of them', async () => {
    const p = await narrowProject();
    const f = field(worker.cookie);
    const narrow = post(p.id, { checkinIds: [p.narrowCheckin], metrics: { [attendance]: 12 } });
    await f.post('/api/field/reports', narrow).expect(201);
    assert.deepEqual(await linksOf(narrow.id), [p.narrowCheckin]);
    // Its own indicator is still required for it.
    const empty = await f.post('/api/field/reports', post(p.id, { checkinIds: [p.narrowCheckin], note: 'Visited.' })).expect(422);
    assert.deepEqual(empty.body.error.details.metrics.map((m) => m.metricId), [attendance]);
    // The project's other check-in (no list) needs both.
    const all = await f.post('/api/field/reports', post(p.id, { checkinIds: [p.checkins[0]], metrics: { [attendance]: 12 } })).expect(422);
    assert.deepEqual(all.body.error.details.metrics.map((m) => m.metricId), [served]);
    // §162: a post for no check-in is an extra entry and needs neither; since it lacks
    // people served, the server links it to no check-in (the narrow one is covered).
    const none = post(p.id, { metrics: { [attendance]: 12 } });
    await f.post('/api/field/reports', none).expect(201);
    assert.deepEqual(await linksOf(none.id), []);
  });

  test('review M1: a post made before an admin changed the check-in\'s list is kept, not refused for good', async () => {
    const p = await narrowProject();
    const shown = new Date(Date.now() - 60 * 60_000);
    // The check-in existed when the phone downloaded its plan (attendance only) ...
    await db('checkins').where({ id: p.narrowCheckin }).update({ created_at: new Date(shown.getTime() - 60 * 60_000) });
    // ... and then the admin switched the list to people served.
    const { rule_id: ruleId } = await db('checkins').where({ id: p.narrowCheckin }).first('rule_id');
    await db('project_checkin_rule_metrics').where({ rule_id: ruleId }).del();
    await db('project_checkin_rule_metrics').insert({ rule_id: ruleId, metric_definition_id: served });
    await db('project_checkin_rules').where({ id: ruleId }).update({ updated_at: db.fn.now() });
    const f = field(worker.cookie);
    const queued = post(p.id, { checkinIds: [p.narrowCheckin], metrics: { [attendance]: 12 }, planAsOf: shown.toISOString(), deviceCreatedAt: shown.toISOString() });
    await f.post('/api/field/reports', queued).expect(201);
    // A phone that downloaded the new plan is held to it.
    const fresh = await f.post('/api/field/reports', post(p.id, { checkinIds: [p.narrowCheckin], metrics: { [attendance]: 12 }, planAsOf: new Date().toISOString() })).expect(422);
    assert.deepEqual(fresh.body.error.details.metrics.map((m) => m.metricId), [served]);
  });

  test('a Fix of an entry for that check-in is held to the same list', async () => {
    const p = await narrowProject();
    const f = field(worker.cookie);
    const original = post(p.id, { checkinIds: [p.narrowCheckin], metrics: { [attendance]: 12 } });
    await f.post('/api/field/reports', original).expect(201);
    const fix = { revisionId: randomUUID(), baseVersion: 1, form: 'entry', entryType: 'visit', visitDate: today, note: null, checkinIds: [], metrics: { [attendance]: 14 }, photoIds: [], appVersion: '2.2.2' };
    const res = await f.post(`/api/field/reports/${original.id}/revisions`, fix);
    assert.ok([200, 201].includes(res.status), `Fix kept (got ${res.status}: ${JSON.stringify(res.body)})`);
  });
});

// Field app 2.2.4 (DECISIONS §162, Julian 2026-12-04): "a field app worker should also be
// able to see all the scheduled check ins coming up when they click into a project and
// send entries to fulfill them but that shouldnt take away their ability to send an extra
// entry, but extra entries shouldnt have anything required, everything is optional."
//   - an Entry for no check-in (an extra entry) is held to no required indicator, but
//     still needs a number, a note or a photo (empty_post);
//   - a Fix of an entry that covers no check-in is the same; one that covers a check-in
//     is still held to its numbers;
//   - an unlinked post without noAutoLink (2.2.3's, and a 2.2.4 extra entry not ×'d) is
//     still linked to the earliest due check-in, but only to one whose required numbers
//     it gives; a 2.2.4 Fix of an entry with no link is never linked;
//   - the bootstrap sends every open check-in after the 14-day window in laterCheckins,
//     and a post may fulfil one of them.
describe('field app 2.2.4: extra entries and the whole schedule (§162)', () => {
  test('an extra entry needs nothing required, only something: a number, a note or a photo', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }, { key: 'people_served', required: true }], due: [-2] });
    const f = field(worker.cookie);
    const extra = post(p.id, { note: 'Dropped off books (extra).', noAutoLink: true, appVersion: '2.2.4' });
    await f.post('/api/field/reports', extra).expect(201);
    assert.deepEqual(await linksOf(extra.id), [], 'an extra entry covers no check-in');
    // One number of two, also fine.
    await f.post('/api/field/reports', post(p.id, { metrics: { [served]: 3 }, noAutoLink: true, appVersion: '2.2.4' })).expect(201);
    // Nothing at all is still refused.
    const empty = await f.post('/api/field/reports', post(p.id, { noAutoLink: true, appVersion: '2.2.4' })).expect(422);
    assert.equal(empty.body.error.code, 'empty_post');
    // For the check-in, its numbers are still required.
    const forIt = await f.post('/api/field/reports', post(p.id, { checkinIds: [p.checkins[0]], note: 'Monthly visit.', appVersion: '2.2.4' })).expect(422);
    assert.equal(forIt.body.error.code, 'indicators_missing');
    assert.deepEqual(forIt.body.error.details.metrics.map((m) => m.metricId).sort((a, b) => a - b), [attendance, served].sort((a, b) => a - b));
  });

  test('a 2.2.3 phone\'s unlinked post is linked only to a check-in whose required numbers it gives', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }], due: [-3] });
    const f = field(worker.cookie);
    // A note only: kept (it is an extra entry), and the monthly check-in stays open.
    const noteOnly = post(p.id, { note: 'Visited.', appVersion: '2.2.3' });
    await f.post('/api/field/reports', noteOnly).expect(201);
    assert.deepEqual(await linksOf(noteOnly.id), []);
    // With the number, as a 2.2.3 phone always sends it: linked, as before.
    const full = post(p.id, { metrics: { [attendance]: 9 }, appVersion: '2.2.3' });
    await f.post('/api/field/reports', full).expect(201);
    assert.deepEqual(await linksOf(full.id), [p.checkins[0]]);
  });

  test('a Fix of an extra entry needs nothing required; a Fix of an entry for a check-in still does', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }], due: [-4] });
    const f = field(worker.cookie);
    const reviewer = await signedInCookie(['admin']);
    const sendBack = (id) => db('field_reports').where({ id }).update({ status: 'needs_changes', review_comment: 'More detail.', reviewed_by: reviewer.id, reviewed_at: new Date() });
    const fix = (overrides) => ({ revisionId: randomUUID(), baseVersion: 1, form: 'entry', entryType: 'visit', visitDate: today, note: 'More detail.', metrics: {}, checkinIds: [], photoIds: [], appVersion: '2.2.4', noAutoLink: true, ...overrides });

    const extra = post(p.id, { note: 'Extra.', noAutoLink: true, appVersion: '2.2.4' });
    await f.post('/api/field/reports', extra).expect(201);
    await sendBack(extra.id);
    const applied = await f.post(`/api/field/reports/${extra.id}/revisions`, fix()).expect(201);
    assert.equal(applied.body.applied, true);
    assert.deepEqual(await linksOf(extra.id), []);

    const linked = post(p.id, { checkinIds: [p.checkins[0]], metrics: { [attendance]: 5 }, appVersion: '2.2.4' });
    await f.post('/api/field/reports', linked).expect(201);
    await sendBack(linked.id);
    const refused = await f.post(`/api/field/reports/${linked.id}/revisions`, fix({ noAutoLink: undefined })).expect(422);
    assert.equal(refused.body.error.code, 'indicators_missing');
  });

  test('a 2.2.4 extra entry without the × still counts for a due check-in when it gives all it asks for (the lead\'s call on PR #30)', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }], due: [-6, -3] });
    const f = field(worker.cookie);
    // A note only: kept, counts for neither.
    const noteOnly = post(p.id, { note: 'Visited.', appVersion: '2.2.4' });
    await f.post('/api/field/reports', noteOnly).expect(201);
    assert.deepEqual(await linksOf(noteOnly.id), []);
    // With the required number: the earliest due one.
    const full = post(p.id, { metrics: { [attendance]: 9 }, appVersion: '2.2.4' });
    await f.post('/api/field/reports', full).expect(201);
    assert.deepEqual(await linksOf(full.id), [p.checkins[0]]);
    // After the × (noAutoLink) never, even with everything.
    const crossed = post(p.id, { metrics: { [attendance]: 9 }, noAutoLink: true, appVersion: '2.2.4' });
    await f.post('/api/field/reports', crossed).expect(201);
    assert.deepEqual(await linksOf(crossed.id), []);
  });

  test('a 2.2.4 Fix of an entry with no link is never linked by the server; an older shell\'s Fix still is', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }], due: [-6, -3] });
    const f = field(worker.cookie);
    const reviewer = await signedInCookie(['admin']);
    const sendBack = (id) => db('field_reports').where({ id }).update({ status: 'needs_changes', review_comment: 'Add the count.', reviewed_by: reviewer.id, reviewed_at: new Date() });
    const fix = (appVersion) => ({ revisionId: randomUUID(), baseVersion: 1, form: 'entry', entryType: 'visit', visitDate: today, note: 'Counted.', metrics: { [attendance]: 7 }, checkinIds: [], photoIds: [], appVersion });
    // Sent as extra entries with a note only (no link), then fixed with the number and no
    // noAutoLink (the phone no longer had the post in its history).
    const newer = post(p.id, { note: 'Visited.', appVersion: '2.2.4' });
    await f.post('/api/field/reports', newer).expect(201);
    await sendBack(newer.id);
    await f.post(`/api/field/reports/${newer.id}/revisions`, fix('2.2.4')).expect(201);
    assert.deepEqual(await linksOf(newer.id), [], 'an extra entry stays extra');
    const older = post(p.id, { note: 'Visited.', appVersion: '2.2.4' });
    await f.post('/api/field/reports', older).expect(201);
    await sendBack(older.id);
    await f.post(`/api/field/reports/${older.id}/revisions`, fix('2.2.3')).expect(201);
    assert.deepEqual(await linksOf(older.id), [p.checkins[0]], 'a 2.2.3 Fix links as before');
  });

  // Release check of main 7fc9dc3 (a11y-staff.desktop "two versions"): a 2.2.4 Add entry
  // post with a note alone was fixed on the phone with the project's required marks it
  // never had, so the Fix was refused on the phone and never sent. The phone now reads
  // which check-ins its own entry covers from the download (entries[].checkinIds).
  test('own entries say which check-ins they cover, so a Fix of an extra entry needs nothing; it crosses a staff edit as a conflict', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance', required: true }], due: [-6] });
    const f = field(worker.cookie);
    const extra = post(p.id, { note: 'The phone\'s first note.', appVersion: '2.2.4' });
    await f.post('/api/field/reports', extra).expect(201);
    const linked = post(p.id, { metrics: { [attendance]: 4 }, appVersion: '2.2.4' });
    await f.post('/api/field/reports', linked).expect(201);
    const other = await signedInCookie(['field']);
    await db('project_assignments').insert({ project_id: p.id, user_id: other.id });
    const reviewer = await signedInCookie(['admin']);
    await db('field_reports').whereIn('id', [extra.id, linked.id]).update({ status: 'approved', reviewed_by: reviewer.id, reviewed_at: new Date() });

    const entries = (await f.get('/api/field/bootstrap').expect(200)).body.entries;
    assert.deepEqual(entries.find((e) => e.id === extra.id).checkinIds, [], 'an extra entry covers none');
    assert.deepEqual(entries.find((e) => e.id === linked.id).checkinIds, [p.checkins[0]], 'the server linked this one itself');
    const seen = (await field(other.cookie).get('/api/field/bootstrap').expect(200)).body.entries.find((e) => e.id === linked.id);
    assert.ok(seen && !('checkinIds' in seen), 'another worker\'s entry does not say');

    // Sent back, then changed by staff (version 2) before the phone's Fix from version 1
    // arrives: the Fix, with nothing required on it, is kept as the second version.
    await db('field_reports').where({ id: extra.id }).update({ status: 'needs_changes', review_comment: 'Please add the attendance.', version: 2 });
    const res = await f
      .post(`/api/field/reports/${extra.id}/revisions`, { revisionId: randomUUID(), baseVersion: 1, form: 'entry', entryType: 'visit', visitDate: today, note: 'The phone\'s fixed note.', metrics: {}, checkinIds: [], photoIds: [], appVersion: '2.2.4' })
      .expect(201);
    assert.equal(res.body.conflict, true);
    assert.equal((await db('field_report_revisions').where({ report_id: extra.id, is_conflict: true }).count('* as n'))[0].n, 1);
    assert.deepEqual(await linksOf(extra.id), []);
  });

  test('the bootstrap sends the check-ins after the window in laterCheckins, and a post may fulfil one', async () => {
    const p = await makeProject({ members: [worker], indicators: [{ key: 'attendance' }], due: [-1, 6, 13, 20, 45] });
    const f = field(worker.cookie);
    const boot = async () => (await f.get('/api/field/bootstrap').expect(200)).body.projects.find((x) => x.id === p.id);
    let mine = await boot();
    assert.deepEqual(mine.checkins.map((c) => c.id), p.checkins.slice(0, 3), 'the 14-day window, as older shells read it');
    assert.deepEqual(mine.laterCheckins.map((c) => c.id), p.checkins.slice(3), 'every later one, in date order');
    assert.deepEqual(Object.keys(mine.laterCheckins[0]).sort(), Object.keys(mine.checkins[0]).sort(), 'the same shape');
    assert.ok(mine.laterCheckins.every((c) => c.state === 'upcoming'));
    assert.equal(mine.nextDue.id, p.checkins[0]);
    // Fulfil the one 45 days ahead, early: linked, and it leaves the lists.
    const early = post(p.id, { checkinIds: [p.checkins[4]], metrics: { [attendance]: 7 }, appVersion: '2.2.4' });
    await f.post('/api/field/reports', early).expect(201);
    assert.deepEqual(await linksOf(early.id), [p.checkins[4]]);
    mine = await boot();
    assert.deepEqual(mine.laterCheckins.map((c) => c.id), [p.checkins[3]]);
  });
});
