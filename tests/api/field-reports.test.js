// Field posts, consents and revisions (§11.2): entry idempotency (§21.1 #1), the
// check-in requirement rule (§21.1 #5 "an entry whose ticked check-in lacks a
// requirement is rejected") and "Fix and resend" revisions with conflicts (§9.7).
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in two field workers with signedInCookie() and makes a
// school project with both on its team and three check-in rules (a monthly visit asking
// for a photo and attendance, a quarterly written report, a well check counting people
// served). Posts go to the real /api/field/reports and /api/field/consents routes with
// the X-SRCA-Client: field header. These are posts WITHOUT a `form` field, as older
// shells send them; the new app's forms are tests/api/field-forms.test.js.
// Why it matters: the phone queues posts offline and resends them until it hears back.
// The server must store each post exactly once however often it arrives, and a Fix built
// on an old version must never overwrite a newer one.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

// seq keeps slugs unique; "today" is the database's srca_today(), the organization's own
// date, so due days agree with the server.
let seq = 0;
const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const metricId = async (key) => (await db('metric_definitions').where({ key }).first('id')).id;

/** A School project with the given members and one check-in per rule. */
async function makeProject({ members = [], rules = [] } = {}) {
  seq += 1;
  const type = await db('project_types').where({ name: 'School / education' }).first();
  const [project] = await db('projects')
    .insert({
      slug: `reports-test-${seq}`,
      name: `Reports test school ${seq}`,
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
  const checkins = {};
  for (const r of rules) {
    const [rule] = await db('project_checkin_rules')
      .insert({
        project_id: project.id,
        name: r.name,
        entry_type: r.entryType ?? 'visit',
        schedule: 'monthly',
        photos_required: r.photos ?? 0,
        report_required: r.report ?? false,
        start_date: addDays(today, -90),
      })
      .returning('id');
    for (const key of r.metrics ?? []) await db('project_checkin_rule_metrics').insert({ rule_id: rule.id, metric_definition_id: await metricId(key) });
    const [c] = await db('checkins').insert({ rule_id: rule.id, due_date: today }).returning('id');
    checkins[r.name] = c.id;
  }
  return { id: project.id, checkins };
}

// Requests as the field app makes them (the X-SRCA-Client header is required on the
// field API and stands in for a CSRF token).
const asField = (cookie) => ({
  post: (url, body) => request.post(url).set('Cookie', cookie).set('X-SRCA-Client', 'field').send(body),
});

// A valid post as an older shell builds it (no form): the phone's own UUID makes a
// resend idempotent.
function report(projectId, overrides = {}) {
  return {
    id: randomUUID(),
    projectId,
    entryType: 'visit',
    visitDate: today,
    deviceCreatedAt: new Date().toISOString(),
    note: 'Visited the classroom.',
    checkinIds: [],
    metrics: {},
    gps: { lat: -9.4312345, lon: 159.9512345, accuracy: 12, status: 'captured' },
    consentIds: [],
    photoIds: [],
    appVersion: 'test-1',
    ...overrides,
  };
}

// A consent record as the phone sends it, valid by default.
function consent(overrides = {}) {
  return {
    id: randomUUID(),
    consenterName: 'Example Person',
    relationship: 'self',
    subjectKind: 'adult',
    subjectName: null,
    allowsPhoto: true,
    allowsStory: true,
    allowsName: false,
    method: 'verbal_recorded_by_staff',
    obtainedAt: new Date().toISOString(),
    ...overrides,
  };
}

let worker;
let colleague;
let school;
before(async () => {
  await resetRateLimits();
  worker = await signedInCookie(['field']);
  colleague = await signedInCookie(['field']);
  school = await makeProject({
    members: [worker, colleague],
    rules: [
      // §9.6 seed template: "Monthly check-in (visit; 1 photo + attendance)".
      { name: 'Monthly check-in', photos: 1, metrics: ['attendance'] },
      { name: 'Quarterly report', report: true },
      { name: 'Quarterly well check', entryType: 'people_served' },
    ],
  });
});

// §21.1 #1: the same post sent twice (or ten times at once) is one row. The repeat is
// acknowledged with 200 so the phone can drop it from its outbox.
describe('entry idempotency (§21.1 #1)', () => {
  test('the same entry sent twice is stored once; the repeat is a 200 duplicate', async () => {
    const body = report(school.id);
    const first = await asField(worker.cookie).post('/api/field/reports', body).expect(201);
    assert.deepEqual(first.body, { id: body.id, status: 'pending_review' });
    const second = await asField(worker.cookie).post('/api/field/reports', body).expect(200);
    assert.deepEqual(second.body, { id: body.id, duplicate: true, status: 'pending_review' });
    const [{ count }] = await db('field_reports').where({ id: body.id }).count();
    assert.equal(count, 1);
  });

  test('10 identical posts sent at once give exactly 1 row', async () => {
    const attendance = await metricId('attendance');
    const body = report(school.id, {
      checkinIds: [school.checkins['Monthly check-in']],
      photoIds: [randomUUID()],
      metrics: { [attendance]: 24 },
    });
    const results = await Promise.all(Array.from({ length: 10 }, () => asField(worker.cookie).post('/api/field/reports', body)));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
    for (const r of results) assert.equal(r.body.id, body.id);
    const [{ count }] = await db('field_reports').where({ id: body.id }).count();
    assert.equal(count, 1);
    // The links were written once, by the copy that inserted.
    assert.equal((await db('field_report_checkins').where({ report_id: body.id })).length, 1);
    const values = await db('field_metric_values').where({ report_id: body.id });
    assert.deepEqual(values.map((v) => [v.metric_definition_id, Number(v.value)]), [[attendance, 24]]);
  });

  test('a repeat is acknowledged even after the worker left the project', async () => {
    const body = report(school.id);
    await asField(worker.cookie).post('/api/field/reports', body).expect(201);
    const leaver = await signedInCookie(['field']);
    const project = await makeProject({ members: [leaver] });
    const own = report(project.id);
    await asField(leaver.cookie).post('/api/field/reports', own).expect(201);
    await db('project_assignments').where({ user_id: leaver.id }).del();
    const again = await asField(leaver.cookie).post('/api/field/reports', own).expect(200);
    assert.equal(again.body.duplicate, true);
  });

  test('the same id from another person is a 409 and changes nothing', async () => {
    const body = report(school.id, { note: 'original' });
    await asField(worker.cookie).post('/api/field/reports', body).expect(201);
    const res = await asField(colleague.cookie).post('/api/field/reports', { ...body, note: 'other' }).expect(409);
    assert.equal(res.body.error.code, 'id_conflict');
    const row = await db('field_reports').where({ id: body.id }).first();
    assert.equal(row.submitted_by, worker.id);
    assert.equal(row.note, 'original');
  });
});

// What a post stores and the input it refuses with a 400 naming the field.
describe('what a post stores', () => {
  test('a new post waits for review, with its GPS, numbers and check-ins', async () => {
    const attendance = await metricId('attendance');
    const body = report(school.id, {
      checkinIds: [school.checkins['Monthly check-in']],
      photoIds: [randomUUID()],
      metrics: { [attendance]: 31 },
    });
    await asField(worker.cookie).post('/api/field/reports', body).expect(201);
    const row = await db('field_reports').where({ id: body.id }).first();
    assert.equal(row.status, 'pending_review');
    assert.equal(row.submitted_by, worker.id);
    assert.equal(row.project_id, school.id);
    assert.equal(row.gps_status, 'captured');
    assert.equal(row.gps_lat, '-9.431235'); // numeric(9,6)
    assert.equal(row.client_app_version, 'test-1');
    assert.equal(row.version, 1);
    assert.equal(row.is_example, false);
    const state = await db('v_checkins').where({ id: school.checkins['Monthly check-in'] }).first('state');
    assert.equal(state.state, 'submitted');
  });

  test('coordinates sent without a fix are not stored', async () => {
    const body = report(school.id, { gps: { lat: -9.4, lon: 159.9, accuracy: 5000, status: 'denied' } });
    await asField(worker.cookie).post('/api/field/reports', body).expect(201);
    const row = await db('field_reports').where({ id: body.id }).first();
    assert.equal(row.gps_status, 'denied');
    assert.equal(row.gps_lat, null);
    assert.equal(row.gps_accuracy_m, null);
  });

  test('bad input is a 400 naming the field', async () => {
    const res = await asField(worker.cookie).post('/api/field/reports', report(school.id, { entryType: 'party', visitDate: '2026-02-30' })).expect(400);
    const paths = res.body.error.details.fields.map((f) => f.path);
    assert.ok(paths.includes('entryType'));
    assert.ok(paths.includes('visitDate'));
    const future = await asField(worker.cookie).post('/api/field/reports', report(school.id, { visitDate: addDays(today, 5) })).expect(400);
    assert.equal(future.body.error.details.fields[0].path, 'visitDate');
    await asField(worker.cookie).post('/api/field/reports', report(school.id, { gps: { status: 'captured' } })).expect(400);
  });

  test('an empty post is refused', async () => {
    const res = await asField(worker.cookie).post('/api/field/reports', report(school.id, { note: '   ' })).expect(422);
    assert.equal(res.body.error.code, 'empty_post');
  });

  test('numbers must be numbers SRCA counts, whole where counted in people', async () => {
    const attendance = await metricId('attendance');
    const unknown = await asField(worker.cookie).post('/api/field/reports', report(school.id, { metrics: { 999999: 3 } })).expect(422);
    assert.equal(unknown.body.error.code, 'unknown_number');
    const fraction = await asField(worker.cookie).post('/api/field/reports', report(school.id, { metrics: { [attendance]: 2.5 } })).expect(422);
    assert.equal(fraction.body.error.code, 'invalid_number');
    const percent = await asField(worker.cookie)
      .post('/api/field/reports', report(school.id, { metrics: { [await metricId('self_sustaining_progress')]: 140 } }))
      .expect(422);
    assert.equal(percent.body.error.code, 'invalid_number');
  });
});

// §21.1 #5: a post that ticks a check-in must give what that check-in asks for (photos,
// numbers, a written report); a check-in removed while the phone was offline is dropped
// from the post rather than refusing it.
describe('check-in requirements (§10.3, §11.2 step 2, §21.1 #5)', () => {
  test('a ticked check-in missing its photo and number is rejected, saying what is missing', async () => {
    const body = report(school.id, { checkinIds: [school.checkins['Monthly check-in']] });
    const res = await asField(worker.cookie).post('/api/field/reports', body).expect(422);
    assert.equal(res.body.error.code, 'checkin_requirements_unmet');
    const [unmet] = res.body.error.details.checkins;
    assert.equal(unmet.checkinId, school.checkins['Monthly check-in']);
    assert.deepEqual(
      unmet.missing.map((m) => m.kind),
      ['photos', 'number'],
    );
    assert.equal(unmet.missing[1].label, 'Attendance');
    assert.equal(await db('field_reports').where({ id: body.id }).first(), undefined);
  });

  test('the photo requirement counts the photo ids the post declares', async () => {
    const attendance = await metricId('attendance');
    const base = { checkinIds: [school.checkins['Monthly check-in']], metrics: { [attendance]: 20 } };
    const noPhoto = await asField(worker.cookie).post('/api/field/reports', report(school.id, base)).expect(422);
    assert.deepEqual(noPhoto.body.error.details.checkins[0].missing, [{ kind: 'photos', needed: 1, given: 0 }]);
    await asField(worker.cookie).post('/api/field/reports', report(school.id, { ...base, photoIds: [randomUUID()] })).expect(201);
  });

  test('a written report is needed when the check-in asks for one', async () => {
    const body = report(school.id, { checkinIds: [school.checkins['Quarterly report']], note: null, photoIds: [randomUUID()] });
    const res = await asField(worker.cookie).post('/api/field/reports', body).expect(422);
    assert.deepEqual(res.body.error.details.checkins[0].missing, [{ kind: 'report' }]);
    await asField(worker.cookie).post('/api/field/reports', { ...body, note: 'Term report.' }).expect(201);
  });

  test("an entry type's default numbers are part of the check-in's requirement (§5.2)", async () => {
    const body = report(school.id, { checkinIds: [school.checkins['Quarterly well check']] });
    const res = await asField(worker.cookie).post('/api/field/reports', body).expect(422);
    const [missing] = res.body.error.details.checkins[0].missing;
    assert.equal(missing.metricId, await metricId('people_served'));
    await asField(worker.cookie)
      .post('/api/field/reports', { ...body, metrics: { [await metricId('people_served')]: 80 } })
      .expect(201);
  });

  test("another project's check-in can't be ticked", async () => {
    const other = await makeProject({ members: [worker], rules: [{ name: 'Elsewhere' }] });
    const res = await asField(worker.cookie)
      .post('/api/field/reports', report(school.id, { checkinIds: [other.checkins.Elsewhere] }))
      .expect(422);
    assert.equal(res.body.error.code, 'checkin_not_in_project');
  });

  test('a check-in removed from the plan while the phone was offline is dropped, and the post is kept', async () => {
    // A rule edit deletes upcoming check-ins nobody reported on; refusing the post
    // would park it on the phone for good (§10.7 rule 7).
    const project = await makeProject({ members: [worker], rules: [{ name: 'Removed later' }, { name: 'Still there' }] });
    const gone = project.checkins['Removed later'];
    await db('checkins').where({ id: gone }).del();
    const body = report(project.id, { checkinIds: [gone, project.checkins['Still there'], 987654321] });
    await asField(worker.cookie).post('/api/field/reports', body).expect(201);
    const links = await db('field_report_checkins').where({ report_id: body.id }).pluck('checkin_id');
    assert.deepEqual(links, [project.checkins['Still there']]);
    // A post that ticked only vanished check-ins still records the visit.
    const onlyGone = report(project.id, { note: '', checkinIds: [gone] });
    await asField(worker.cookie).post('/api/field/reports', onlyGone).expect(201);
    assert.equal((await db('field_report_checkins').where({ report_id: onlyGone.id })).length, 0);
  });
});

// Consents are sent before the posts and photos that use them, in batches that may be
// resent. A child's consent must come from a parent or guardian (§2.5).
describe('consents (§10.3, POST /api/field/consents)', () => {
  test('a batch is stored once, and sending it again accepts it again', async () => {
    const batch = [consent(), consent({ subjectKind: 'child', relationship: 'parent_or_guardian', subjectName: 'Example Child' })];
    const first = await asField(worker.cookie).post('/api/field/consents', batch).expect(200);
    assert.deepEqual(first.body, { accepted: batch.map((c) => c.id), rejected: [] });
    const again = await asField(worker.cookie).post('/api/field/consents', batch).expect(200);
    assert.deepEqual(again.body.accepted, batch.map((c) => c.id));
    const rows = await db('consent_records').whereIn('id', batch.map((c) => c.id));
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.obtained_by === worker.id && r.withdrawn_at === null));
  });

  test("a child's consent must come from a parent or guardian", async () => {
    const res = await asField(worker.cookie).post('/api/field/consents', [consent({ subjectKind: 'child', relationship: 'self' })]).expect(400);
    assert.equal(res.body.error.details.fields[0].path, '0.relationship');
  });

  test("an id already used for someone else's consent is rejected, not taken over", async () => {
    const c = consent({ consenterName: 'First Person' });
    await asField(worker.cookie).post('/api/field/consents', [c]).expect(200);
    const res = await asField(colleague.cookie).post('/api/field/consents', [{ ...c, consenterName: 'Someone Else' }]).expect(200);
    assert.deepEqual(res.body, { accepted: [], rejected: [c.id] });
    assert.equal((await db('consent_records').where({ id: c.id }).first()).consenter_name, 'First Person');
  });

  test("a story's consent is linked to its post; an unsent consent is refused", async () => {
    const c = consent();
    const body = report(school.id, { entryType: 'story', note: 'A story.', consentIds: [c.id] });
    const early = await asField(worker.cookie).post('/api/field/reports', body).expect(422);
    assert.equal(early.body.error.code, 'consent_not_found');
    await asField(worker.cookie).post('/api/field/consents', [c]).expect(200);
    await asField(worker.cookie).post('/api/field/reports', body).expect(201);
    assert.equal((await db('consent_records').where({ id: c.id }).first()).report_id, body.id);
    // Only consents the poster recorded may be used.
    const theirs = consent();
    await asField(colleague.cookie).post('/api/field/consents', [theirs]).expect(200);
    const res = await asField(worker.cookie).post('/api/field/reports', report(school.id, { consentIds: [theirs.id] })).expect(422);
    assert.equal(res.body.error.code, 'consent_not_found');
  });
});

// Fix and resend (§9.7): a revision names the version it was built on. On the current
// version it replaces the content; on an old one it is stored as a conflict for staff,
// and the post is not touched.
describe('revisions ("Fix and resend", §11.2, §9.7)', () => {
  test('a revision on the current version replaces the content, bumps the version and goes back to review', async () => {
    const attendance = await metricId('attendance');
    const original = report(school.id, { note: 'first try', metrics: { [attendance]: 10 } });
    await asField(worker.cookie).post('/api/field/reports', original).expect(201);
    await db('field_reports').where({ id: original.id }).update({ status: 'needs_changes', review_comment: 'Please retake the photo.' });

    const revision = { ...report(school.id), revisionId: randomUUID(), baseVersion: 1, note: 'second try', metrics: { [attendance]: 12 } };
    delete revision.id;
    const res = await asField(worker.cookie).post(`/api/field/reports/${original.id}/revisions`, revision).expect(201);
    assert.deepEqual(res.body, { id: original.id, revisionId: revision.revisionId, applied: true, conflict: false, version: 2, status: 'pending_review' });

    const row = await db('field_reports').where({ id: original.id }).first();
    assert.equal(row.note, 'second try');
    assert.equal(row.version, 2);
    assert.equal(row.status, 'pending_review');
    const values = await db('field_metric_values').where({ report_id: original.id });
    assert.deepEqual(values.map((v) => Number(v.value)), [12]);

    // The original is kept as version 1, the change as version 2.
    const history = await db('field_report_revisions').where({ report_id: original.id }).orderBy('version');
    assert.deepEqual(history.map((h) => [h.version, h.is_conflict, h.base_version]), [[1, false, 0], [2, false, 1]]);
    assert.equal(history[0].snapshot.note, 'first try');
    assert.deepEqual(history[0].snapshot.metrics, { [attendance]: 10 });
    assert.equal(history[1].snapshot.note, 'second try');
    assert.equal(history[1].revision_client_id, revision.revisionId);

    // Sending the same revision again changes nothing.
    const again = await asField(worker.cookie).post(`/api/field/reports/${original.id}/revisions`, revision).expect(200);
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.version, 2);
    assert.equal((await db('field_report_revisions').where({ report_id: original.id })).length, 2);
  });

  test('a revision built on an old version is stored as a conflict and the post is untouched', async () => {
    const original = report(school.id, { note: 'v1' });
    await asField(worker.cookie).post('/api/field/reports', original).expect(201);
    const rev = (note, baseVersion) => ({ ...report(school.id, { note }), id: original.id, revisionId: randomUUID(), baseVersion });
    await asField(worker.cookie).post(`/api/field/reports/${original.id}/revisions`, rev('v2', 1)).expect(201);
    const stale = rev('edited offline from v1', 1);
    const res = await asField(worker.cookie).post(`/api/field/reports/${original.id}/revisions`, stale).expect(201);
    assert.equal(res.body.applied, false);
    assert.equal(res.body.conflict, true);
    assert.equal(res.body.version, 2);
    const row = await db('field_reports').where({ id: original.id }).first();
    assert.equal(row.note, 'v2');
    const conflict = await db('field_report_revisions').where({ revision_client_id: stale.revisionId }).first();
    assert.equal(conflict.is_conflict, true);
    assert.equal(conflict.resolution, null);
    assert.equal(conflict.snapshot.note, 'edited offline from v1');
  });

  test('revisions are checked like posts and only for the poster', async () => {
    const original = report(school.id);
    await asField(worker.cookie).post('/api/field/reports', original).expect(201);
    const revisionOf = (reportId, projectId, overrides) => ({ ...report(projectId, overrides), id: reportId, revisionId: randomUUID(), baseVersion: 1 });
    const unmet = await asField(worker.cookie)
      .post(`/api/field/reports/${original.id}/revisions`, revisionOf(original.id, school.id, { checkinIds: [school.checkins['Monthly check-in']] }))
      .expect(422);
    assert.equal(unmet.body.error.code, 'checkin_requirements_unmet');
    const theirs = await asField(colleague.cookie).post(`/api/field/reports/${original.id}/revisions`, revisionOf(original.id, school.id)).expect(403);
    assert.equal(theirs.body.error.code, 'not_your_report');
    const nowhere = randomUUID();
    await asField(worker.cookie).post(`/api/field/reports/${nowhere}/revisions`, revisionOf(nowhere, school.id)).expect(404);
    const elsewhere = await makeProject({ members: [worker] });
    const moved = await asField(worker.cookie).post(`/api/field/reports/${original.id}/revisions`, revisionOf(original.id, elsewhere.id)).expect(422);
    assert.equal(moved.body.error.code, 'report_mismatch');
    const otherPost = await asField(worker.cookie).post(`/api/field/reports/${original.id}/revisions`, revisionOf(randomUUID(), school.id)).expect(422);
    assert.equal(otherPost.body.error.code, 'report_mismatch');
    assert.equal((await db('field_report_revisions').where({ report_id: original.id })).length, 0);
  });
});
