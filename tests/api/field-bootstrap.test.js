// GET /api/field/bootstrap (§11.2): the documented shape, only assigned projects,
// only check-ins that are overdue, due or upcoming within field_upcoming_days, progress
// from v_project_progress, the user's own post statuses, and a strong ETag with 304.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');

const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const metricId = async (key) => (await db('metric_definitions').where({ key }).first('id')).id;
let seq = 0;

async function project({ typeName = 'School / education', members = [], business = null, rules = [] }) {
  seq += 1;
  const type = await db('project_types').where({ name: typeName }).first();
  const [p] = await db('projects')
    .insert({
      slug: `bootstrap-test-${seq}`,
      name: `Bootstrap test ${seq}`,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: (await db('provinces').first('id')).id,
      area_label: `Example area ${seq}`,
      public_lat: -9.43,
      public_lon: 159.95,
      start_date: addDays(today, -120),
      end_date: addDays(today, 200),
      status: 'active',
      is_example: true,
    })
    .returning('id');
  if (members.length) await db('project_assignments').insert(members.map((m) => ({ project_id: p.id, user_id: m.id })));
  if (business) {
    const [bp] = await db('business_profiles').insert({ project_id: p.id, slug: `bootstrap-biz-${seq}`, started_on: today, is_example: true }).returning('id');
    const [v] = await db('business_profile_versions').insert({ business_profile_id: bp.id, version_no: 1, name: business }).returning('id');
    await db('business_profiles').where({ id: bp.id }).update({ draft_version_id: v.id });
  }
  const checkins = {};
  for (const r of rules) {
    const [rule] = await db('project_checkin_rules')
      .insert({
        project_id: p.id,
        name: r.name,
        entry_type: r.entryType ?? 'visit',
        schedule: r.schedule ?? 'monthly',
        photos_required: r.photos ?? 0,
        report_required: r.report ?? false,
        counts_toward_completion: r.completion ?? false,
        is_active: r.active ?? true,
        start_date: addDays(today, -120),
        end_date: addDays(today, r.endOffset ?? 200),
      })
      .returning('id');
    for (const key of r.metrics ?? []) await db('project_checkin_rule_metrics').insert({ rule_id: rule.id, metric_definition_id: await metricId(key) });
    for (const [label, offset] of Object.entries(r.due)) {
      const [c] = await db('checkins').insert({ rule_id: rule.id, due_date: addDays(today, offset) }).returning('id');
      checkins[label] = c.id;
    }
  }
  return { id: p.id, checkins };
}

const get = (cookie, url = '/api/field/bootstrap') => request.get(url).set('Cookie', cookie).set('X-SRCA-Client', 'field');

let worker;
let school;
let shop;
let notMine;
before(async () => {
  await resetRateLimits();
  worker = await signedInCookie(['field'], { displayName: 'Mere Example Worker' });
  school = await project({
    members: [worker],
    rules: [
      // due window 7 days (the column default): -20 is overdue, -2 is due.
      { name: 'Monthly check-in', photos: 1, metrics: ['attendance'], due: { overdue: -20, due: -2, soon: 5, later: 30 } },
      { name: 'Holiday visit', due: { skipped: -1 } },
      // Taken out of the plan yesterday; today's check-in stayed only for an entry that
      // was then rejected, so it no longer counts (v_checkins.is_tracked) and isn't sent.
      { name: 'Removed rule', active: false, endOffset: -1, due: { inactive: 0 } },
      { name: 'Quarterly well check', entryType: 'people_served', due: { wellCheck: 3 } },
    ],
  });
  await db('checkins').where({ id: school.checkins.skipped }).update({ skipped_at: new Date(), skipped_by: worker.id, skipped_reason: 'School holiday' });
  shop = await project({
    typeName: 'Small business',
    members: [worker],
    business: 'Example bakery',
    rules: [{ name: 'Before photos', schedule: 'once', completion: true, due: { farAway: 40 } }],
  });
  notMine = await project({ rules: [{ name: 'Someone else', due: { theirs: 0 } }] });
});

describe('shape (§11.2)', () => {
  test('top level, user, settings, metric definitions and entry-type defaults', async () => {
    const { body } = await get(worker.cookie).expect(200).expect('Content-Type', /json/);
    assert.deepEqual(Object.keys(body).sort(), ['entryTypeDefaults', 'metricDefinitions', 'myReports', 'projects', 'serverTime', 'settings', 'today', 'user']);
    assert.ok(!Number.isNaN(Date.parse(body.serverTime)));
    assert.equal(body.today, today);
    assert.deepEqual(body.user, { id: worker.id, displayName: 'Mere Example Worker', firstName: 'Mere', roles: ['field'] });
    assert.deepEqual(body.settings, { photoMaxPx: 1600, photoQuality: 0.7, wifiOnlyDefault: false, upcomingDays: 14 });

    const attendance = body.metricDefinitions.find((m) => m.key === 'attendance');
    assert.deepEqual(attendance, { id: await metricId('attendance'), key: 'attendance', label: 'Attendance', unit: 'people', valueType: 'integer' });
    assert.deepEqual(body.entryTypeDefaults, {
      people_served: [await metricId('people_served')],
      business_metrics: await Promise.all(['employees', 'hours_worked', 'monthly_revenue', 'self_sustaining_progress'].map(metricId)),
    });
  });

  test('projects: only assigned ones, each with the documented fields', async () => {
    const { body } = await get(worker.cookie).expect(200);
    assert.deepEqual(body.projects.map((p) => p.id).sort((a, b) => a - b), [school.id, shop.id]);
    assert.ok(!body.projects.some((p) => p.id === notMine.id));
    const s = body.projects.find((p) => p.id === school.id);
    assert.deepEqual(Object.keys(s).sort(), [
      'area', 'checkins', 'coverThumbUrl', 'focus', 'focusName', 'id', 'isExample', 'kind', 'name', 'nextDue', 'pillar', 'pillarName', 'progress', 'publicLat', 'publicLon',
    ]);
    assert.equal(s.kind, 'project');
    assert.equal(s.focus, 'edu');
    assert.equal(s.pillar, 'education');
    assert.equal(s.pillarName, 'Education');
    assert.equal(s.publicLat, -9.43);
    assert.equal(s.publicLon, 159.95);
    assert.equal(s.coverThumbUrl, null);
    assert.equal(s.isExample, true);
    const b = body.projects.find((p) => p.id === shop.id);
    assert.equal(b.kind, 'business');
    assert.equal(b.name, 'Example bakery');
    assert.equal(b.pillar, 'jobs');
  });
});

describe('check-ins sent (§10.2, §11.2)', () => {
  test('overdue, due and upcoming within the window; overdue first; not skipped, untracked or later ones', async () => {
    const { body } = await get(worker.cookie).expect(200);
    const s = body.projects.find((p) => p.id === school.id);
    const c = school.checkins;
    assert.deepEqual(s.checkins.map((x) => x.id), [c.overdue, c.due, c.wellCheck, c.soon]);
    assert.deepEqual(s.checkins.map((x) => x.state), ['overdue', 'due', 'upcoming', 'upcoming']);
    const overdue = s.checkins[0];
    assert.deepEqual(overdue, {
      id: c.overdue,
      name: 'Monthly check-in',
      dueDate: addDays(today, -20),
      dueBy: addDays(today, -13),
      state: 'overdue',
      entryType: 'visit',
      photosRequired: 1,
      reportRequired: false,
      metricIds: [await metricId('attendance')],
    });
    // A people-served check-in asks for its entry type's default number (§5.2).
    assert.deepEqual(s.checkins.find((x) => x.id === c.wellCheck).metricIds, [await metricId('people_served')]);
    assert.deepEqual(s.nextDue, { id: c.overdue, name: 'Monthly check-in', dueDate: addDays(today, -20), state: 'overdue' });
  });

  test('a project with nothing in the window sends no check-ins but still names its next one', async () => {
    const { body } = await get(worker.cookie).expect(200);
    const b = body.projects.find((p) => p.id === shop.id);
    assert.deepEqual(b.checkins, []);
    assert.deepEqual(b.nextDue, { id: shop.checkins.farAway, name: 'Before photos', dueDate: addDays(today, 40), state: 'upcoming' });
  });

  test('a paused project still lists, but asks for nothing', async () => {
    const other = await signedInCookie(['field']);
    const paused = await project({ members: [other], rules: [{ name: 'Monthly check-in', due: { late: -20, soon: 3 } }] });
    await db('projects').where({ id: paused.id }).update({ status: 'paused' });
    const { body } = await get(other.cookie).expect(200);
    const p = body.projects.find((x) => x.id === paused.id);
    assert.deepEqual(p.checkins, []);
    assert.equal(p.nextDue, null);
  });

  test('progress comes from v_project_progress, by kind', async () => {
    const { body } = await get(worker.cookie).expect(200);
    for (const p of body.projects) {
      const row = await db('v_project_progress').where({ project_id: p.id }).first();
      assert.deepEqual(p.progress, { kind: row.progress_kind, pct: row.progress_pct, pctWithSubmitted: row.progress_pct_with_submitted });
    }
    assert.equal(body.projects.find((p) => p.id === school.id).progress.kind, 'on_schedule');
    assert.equal(body.projects.find((p) => p.id === school.id).progress.pct, 0); // one overdue, none kept
    assert.deepEqual(body.projects.find((p) => p.id === shop.id).progress, { kind: 'completion', pct: 0, pctWithSubmitted: 0 });
  });
});

describe('ETag and 304', () => {
  test('a strong ETag, revalidated every time; the same tag gets a bodiless 304', async () => {
    const first = await get(worker.cookie).expect(200);
    const etag = first.headers.etag;
    assert.match(etag, /^"[A-Za-z0-9_-]{43}"$/);
    assert.equal(first.headers['cache-control'], 'private, no-cache');
    const again = await get(worker.cookie).set('If-None-Match', etag).expect(304);
    assert.equal(again.text, '');
    assert.equal(again.headers.etag, etag);
    // RFC 9110: If-None-Match uses the weak comparison and may list several tags.
    await get(worker.cookie).set('If-None-Match', `"other", W/${etag}`).expect(304);
    await get(worker.cookie).set('If-None-Match', '"something-else"').expect(200);
  });

  test('a post that changes a check-in changes the tag, and the post shows in myReports', async () => {
    const before = await get(worker.cookie).expect(200);
    const id = randomUUID();
    await request
      .post('/api/field/reports')
      .set('Cookie', worker.cookie)
      .set('X-SRCA-Client', 'field')
      .send({
        id,
        projectId: school.id,
        entryType: 'visit',
        visitDate: today,
        deviceCreatedAt: new Date().toISOString(),
        note: 'Late check-in',
        checkinIds: [school.checkins.overdue],
        metrics: { [await metricId('attendance')]: 18 },
        gps: { status: 'unavailable' },
        photoIds: [randomUUID()],
        appVersion: 'test-1',
      })
      .expect(201);
    const after = await get(worker.cookie).set('If-None-Match', before.headers.etag).expect(200);
    assert.notEqual(after.headers.etag, before.headers.etag);
    const s = after.body.projects.find((p) => p.id === school.id);
    // Submitted check-ins leave the to-do list; the phone shows them as Waiting itself.
    assert.ok(!s.checkins.some((c) => c.id === school.checkins.overdue));
    assert.equal(s.progress.pct, 100);
    assert.deepEqual(after.body.myReports, [{ id, status: 'pending_review', reviewComment: null, version: 1 }]);
  });
});

describe('since and settings', () => {
  test('since limits myReports to posts changed after it; a bad value is a 400', async () => {
    const all = await get(worker.cookie).expect(200);
    assert.equal(all.body.myReports.length, 1);
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const recent = await get(worker.cookie, `/api/field/bootstrap?since=${encodeURIComponent(hourAgo)}`).expect(200);
    assert.equal(recent.body.myReports.length, 1);
    const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
    const none = await get(worker.cookie, `/api/field/bootstrap?since=${encodeURIComponent(inAnHour)}`).expect(200);
    assert.deepEqual(none.body.myReports, []);
    // Projects and check-ins are always sent in full.
    assert.equal(none.body.projects.length, 2);
    await get(worker.cookie, '/api/field/bootstrap?since=yesterday').expect(400);
  });

  test('the upcoming window follows the field_upcoming_days setting', async () => {
    await db('settings').insert({ key: 'field_upcoming_days', value: JSON.stringify(4) }).onConflict('key').merge();
    clearSettingsCache();
    try {
      const { body } = await get(worker.cookie).expect(200);
      assert.equal(body.settings.upcomingDays, 4);
      const ids = body.projects.find((p) => p.id === school.id).checkins.map((c) => c.id);
      assert.ok(ids.includes(school.checkins.wellCheck)); // in 3 days
      assert.ok(!ids.includes(school.checkins.soon)); // in 5 days
    } finally {
      await db('settings').where({ key: 'field_upcoming_days' }).del();
      clearSettingsCache();
    }
  });
});
