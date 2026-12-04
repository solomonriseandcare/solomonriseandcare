// GET /api/field/bootstrap (§11.2): the documented shape, only assigned projects,
// only check-ins that are overdue, due or upcoming within the fixed 14-day window,
// progress from v_project_progress, the user's own post statuses, and a strong ETag
// with 304. Since the redesign (DECISIONS-OVERNIGHT "bootstrap superset") the answer
// keeps every key older shells read and adds the new app's: field-bootstrap-v2 cases
// at the end of this file.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in a field worker with signedInCookie() and builds three
// projects with project(): a school the worker is on (check-ins overdue, due, soon,
// later, skipped and from a rule taken out of the plan), a small business the worker is
// on, and a project the worker is not on. "today" is the database's srca_today(), the
// day the server judges by. Requests carry X-SRCA-Client: field, as the phone sends.
// Why it matters: the bootstrap is everything the phone holds offline. What it leaves
// out the worker can't see; what it includes leaves the server, so it must never carry
// a colleague's waiting entry, staff-only words, GPS or another team's project.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');
const { dueState, todayIn } = await import('../../src/services/due-state.js');
const { checkinFormOf } = await import('../../src/services/checkins.js');

const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const metricId = async (key) => (await db('metric_definitions').where({ key }).first('id')).id;
let seq = 0;

// A project with its team, optional business profile and check-in rules. Each rule's
// `due` maps a name to a day offset from today; the ids of the check-ins made are
// returned under those names (school.checkins.overdue and so on), so tests can refer to
// them by meaning.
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

// GET the bootstrap as the field app does.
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

// The documented answer shape. Older shells still installed on phones read some keys, so
// the answer is a superset: keys are added, never removed or renamed.
describe('shape (§11.2)', () => {
  test('top level, user, settings, metric definitions and entry-type defaults', async () => {
    const { body } = await get(worker.cookie).expect(200).expect('Content-Type', /json/);
    // Superset: every key shells before 2.0.0 read, plus the new app's.
    const OLD = ['entryTypeDefaults', 'metricDefinitions', 'myReports', 'projects', 'serverTime', 'settings', 'today', 'user'];
    // Field app 2.2.0 (R46): no `todo` key. No shell ever read the server's To do list.
    assert.deepEqual(Object.keys(body).sort(), [...OLD, 'entries', 'olderOwnEntries'].sort());
    assert.ok(!('todo' in body));
    assert.ok(!Number.isNaN(Date.parse(body.serverTime)));
    assert.equal(body.today, today);
    const { email, ...userRest } = body.user;
    assert.match(email, /@/);
    assert.deepEqual(userRest, {
      id: worker.id, displayName: 'Mere Example Worker', firstName: 'Mere', roles: ['field'],
      phone: null, initials: 'MW', prefs: { language: 'en', textSize: 'normal', updatedAt: null },
    });
    // Fixed in code (brief §2.11); mapTiles is null without MAP_TILES_URL.
    assert.deepEqual(body.settings, { photoMaxPx: 1600, photoQuality: 0.7, wifiOnlyDefault: false, upcomingDays: 14, mapTiles: null });

    const attendance = body.metricDefinitions.find((m) => m.key === 'attendance');
    assert.deepEqual(attendance, { id: await metricId('attendance'), key: 'attendance', label: 'Attendance', unit: 'people', valueType: 'integer', retired: false, allowsRemovals: false });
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
      // added by the redesign
      'address', 'exactLat', 'exactLon', 'indicators', 'olderEntries', 'photoIds',
      // field app 2.2.4 (DECISIONS §162): the check-ins after the window
      'laterCheckins',
    ].sort());
    assert.equal(s.exactLat, null);
    assert.equal(s.address, null);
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

// Which check-ins the phone is told about: overdue, due and upcoming within 14 days,
// never skipped ones or ones from a rule taken out of the plan. Due states are judged
// on the staff time zone's day, not the server's (R22).
describe('check-ins sent (§10.2, §11.2)', () => {
  test('overdue, due and upcoming within the window; overdue first; not skipped, untracked or later ones', async () => {
    const { body } = await get(worker.cookie).expect(200);
    const s = body.projects.find((p) => p.id === school.id);
    const c = school.checkins;
    assert.deepEqual(s.checkins.map((x) => x.id), [c.overdue, c.due, c.wellCheck, c.soon]);
    // R22: dueState's rule. Two days ago is late on the phone and in the admin alike,
    // though the rule's 7-day window still calls it due in Projects → Check-ins.
    assert.deepEqual(s.checkins.map((x) => x.state), ['overdue', 'overdue', 'upcoming', 'upcoming']);
    for (const x of s.checkins) assert.equal(x.state, { late: 'overdue', due: 'due', upcoming: 'upcoming' }[dueState(x.dueDate, body.today)]);
    const overdue = s.checkins[0];
    const monthlyRule = (await db('checkins').where({ id: c.overdue }).first('rule_id')).rule_id;
    assert.deepEqual(overdue, {
      id: c.overdue,
      ruleId: monthlyRule,
      name: 'Monthly check-in',
      ruleName: 'Monthly check-in',
      // A photo and attendance: an Entry (services/checkins.js checkinFormOf).
      form: 'entry',
      dueDate: addDays(today, -20),
      dueBy: addDays(today, -13),
      state: 'overdue',
      entryType: 'visit',
      photosRequired: 1,
      reportRequired: false,
      metricIds: [await metricId('attendance')],
      // Its own list (per-check-in indicators, DECISIONS §156): the form shows only it.
      indicatorIds: [await metricId('attendance')],
      schedule: 'monthly',
      every: 1,
    });
    // A people-served check-in asks for its entry type's default number (§5.2), and has
    // no list of its own, so its form shows every indicator of the project.
    assert.deepEqual(s.checkins.find((x) => x.id === c.wellCheck).metricIds, [await metricId('people_served')]);
    assert.deepEqual(s.checkins.find((x) => x.id === c.wellCheck).indicatorIds, []);
    assert.deepEqual(s.nextDue, { id: c.overdue, name: 'Monthly check-in', dueDate: addDays(today, -20), state: 'overdue', form: 'entry' });
  });

  test('R22: the due states match dueState at the time-zone edge (the staff day, not the server\'s)', async () => {
    // Kiritimati (UTC+14) and Pago Pago (UTC-11) are 25 hours apart, so their calendar
    // days always differ: a check-in due on Kiritimati's today is due there and still
    // upcoming in Pago Pago; one due on Pago Pago's today is due there and late in
    // Kiritimati. The bootstrap reads the staff time zone setting, as dueState does.
    const KIRITIMATI = 'Pacific/Kiritimati';
    const PAGO = 'Pacific/Pago_Pago';
    const other = await signedInCookie(['field']);
    const ahead = todayIn(KIRITIMATI);
    const behind = todayIn(PAGO);
    assert.notEqual(ahead, behind);
    const p = await project({ members: [other], rules: [{ name: 'Edge check', schedule: 'weekly', due: {} }] });
    const ruleId = (await db('project_checkin_rules').where({ project_id: p.id }).first('id')).id;
    const [onAhead] = await db('checkins').insert({ rule_id: ruleId, due_date: ahead }).returning('id');
    const [onBehind] = await db('checkins').insert({ rule_id: ruleId, due_date: behind }).returning('id');
    const before = (await db('settings').where({ key: 'staff_time_zone' }).first('value'))?.value;
    const states = async (tz) => {
      await db('settings').insert({ key: 'staff_time_zone', value: JSON.stringify(tz) }).onConflict('key').merge();
      clearSettingsCache();
      const { body } = await get(other.cookie).expect(200);
      assert.equal(body.today, todayIn(tz), `today is the staff day in ${tz}`);
      const list = body.projects.find((x) => x.id === p.id).checkins;
      for (const c of list) assert.equal(c.state, { late: 'overdue', due: 'due', upcoming: 'upcoming' }[dueState(c.dueDate, todayIn(tz))], `${tz} ${c.dueDate}`);
      return Object.fromEntries(list.map((c) => [c.id, c.state]));
    };
    try {
      assert.deepEqual(await states(KIRITIMATI), { [onAhead.id]: 'due', [onBehind.id]: 'overdue' });
      assert.deepEqual(await states(PAGO), { [onAhead.id]: 'upcoming', [onBehind.id]: 'due' });
    } finally {
      if (before === undefined) await db('settings').where({ key: 'staff_time_zone' }).del();
      else await db('settings').where({ key: 'staff_time_zone' }).update({ value: JSON.stringify(before) });
      clearSettingsCache();
    }
  });

  test('a draft or deleted project leaves the bootstrap, and posting to it is 403 not_assigned (D8)', async () => {
    const other = await signedInCookie(['field']);
    const draft = await project({ members: [other], rules: [{ name: 'Draft check', due: { d: 0 } }] });
    const gone = await project({ members: [other], rules: [{ name: 'Gone check', due: { g: 0 } }] });
    const kept = await project({ members: [other] });
    await db('projects').where({ id: draft.id }).update({ is_draft: true, is_published: false });
    await db('projects').where({ id: gone.id }).update({ deleted_at: new Date(), is_published: false });
    const { body } = await get(other.cookie).expect(200);
    assert.deepEqual(body.projects.map((x) => x.id), [kept.id]);
    for (const id of [draft.id, gone.id]) {
      const res = await request
        .post('/api/field/reports')
        .set('Cookie', other.cookie)
        .set('X-SRCA-Client', 'field')
        .send({ id: randomUUID(), projectId: id, form: 'entry', entryType: 'visit', visitDate: today, deviceCreatedAt: new Date().toISOString(), note: 'x', checkinIds: [], metrics: {}, gps: { status: 'unavailable' }, consentIds: [], photoIds: [], appVersion: '2.2.0' })
        .expect(403);
      assert.equal(res.body.error.code, 'not_assigned');
    }
    // An admin sees every live project but not these.
    const admin = await signedInCookie(['admin']);
    const all = (await get(admin.cookie).expect(200)).body.projects.map((x) => x.id);
    assert.ok(!all.includes(draft.id) && !all.includes(gone.id));
  });

  test('a project with nothing in the window sends no check-ins but still names its next one', async () => {
    const { body } = await get(worker.cookie).expect(200);
    const b = body.projects.find((p) => p.id === shop.id);
    assert.deepEqual(b.checkins, []);
    assert.deepEqual(b.nextDue, { id: shop.checkins.farAway, name: 'Before photos', dueDate: addDays(today, 40), state: 'upcoming', form: 'entry' });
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

// The phone revalidates the bootstrap on every sync. A strong ETag lets an unchanged
// answer come back as a bodiless 304, which saves data on slow mobile networks.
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

// ?since= limits myReports to recent changes so a sync stays small; projects and
// check-ins are always sent in full.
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

  test('the upcoming window is fixed at 14 days (brief §2.11): the old setting no longer moves it', async () => {
    await db('settings').insert({ key: 'field_upcoming_days', value: JSON.stringify(4) }).onConflict('key').merge();
    clearSettingsCache();
    try {
      const { body } = await get(worker.cookie).expect(200);
      assert.equal(body.settings.upcomingDays, 14);
      const ids = body.projects.find((p) => p.id === school.id).checkins.map((c) => c.id);
      assert.ok(ids.includes(school.checkins.wellCheck)); // in 3 days
      assert.ok(ids.includes(school.checkins.soon)); // in 5 days
      assert.ok(!ids.includes(school.checkins.later)); // in 30 days
    } finally {
      await db('settings').where({ key: 'field_upcoming_days' }).del();
      clearSettingsCache();
    }
  });
});

// ---------------------------------------------------------------------------------
// The redesign's additions (brief §1.3, §1.5, §1.6): exact point and address,
// indicators, the photo strip, entries (privacy and caps), To do and prefs.
// ---------------------------------------------------------------------------------

// An entry inserted directly on a project, by a given worker, in a given state.
async function entryRow(projectId, by, { status = 'approved', entryType = 'visit', visitOffset = -1, note = null, aboutName = null, reviewComment = null, reviewer = null } = {}) {
  const [r] = await db('field_reports')
    .insert({
      project_id: projectId,
      entry_type: entryType,
      submitted_by: by.id,
      device_created_at: new Date(),
      visit_date: addDays(today, visitOffset),
      note,
      about_name: aboutName,
      gps_status: 'captured',
      gps_lat: -9.4312345,
      gps_lon: 159.9512345,
      status,
      reviewed_by: status === 'approved' || status === 'needs_changes' ? (reviewer?.id ?? null) : null,
      reviewed_at: status === 'approved' || status === 'needs_changes' ? new Date() : null,
      review_comment: reviewComment,
      client_app_version: 'test-1',
      is_example: true,
    })
    .returning('id');
  return r.id;
}

// A photo attached to an entry, inserted directly.
async function photoOf(reportId, by, takenAt = new Date()) {
  const id = randomUUID();
  const sha = Buffer.alloc(32, seq++).toString('hex');
  await db('media').insert({ id, kind: 'field_photo', mime_type: 'image/jpeg', width: 10, height: 10, byte_size: 100, sha256: sha, report_id: reportId, uploaded_by: by.id, taken_at: takenAt, is_example: true });
  return id;
}

describe('redesign additions (bootstrap superset)', () => {
  let me;
  let colleague;
  let admin;
  let site;
  let other;
  const ids = {};

  before(async () => {
    me = await signedInCookie(['field'], { displayName: 'Ana Field' });
    colleague = await signedInCookie(['field'], { displayName: 'Ben Colleague Smith' });
    admin = await signedInCookie(['admin']);
    site = await project({
      members: [me, colleague],
      rules: [
        { name: 'Weekly visit', schedule: 'weekly', due: { lateOld: -30, lateNew: -15, soon: 4 } },
        { name: 'Monthly numbers', due: { soonMonthly: 6 } },
      ],
    });
    other = await project({ members: [me], rules: [{ name: 'Monthly check-in', due: { otherSoon: 10 } }] });
    await db('projects').where({ id: site.id }).update({ exact_lat: '-9.431234', exact_lon: '159.955678', address: 'Behind the market, White River' });
    const attendance = await metricId('attendance');
    const served = await metricId('people_served');
    const [retiredMetric] = await db('metric_definitions').insert({ key: `retired_test_${seq}`, unit: 'things', value_type: 'integer', aggregation: 'sum', period: 'all_time', retired_at: new Date() }).returning('id');
    await db('project_indicators').insert([
      { project_id: site.id, metric_definition_id: served, required: false, sort_order: 20 },
      { project_id: site.id, metric_definition_id: attendance, required: true, sort_order: 10 },
      { project_id: site.id, metric_definition_id: retiredMetric.id, required: true, sort_order: 5 },
    ]);
    ids.retiredMetric = retiredMetric.id;
    ids.approvedStory = await entryRow(site.id, colleague, { entryType: 'story', note: 'A story.', aboutName: 'Rose', reviewer: admin, visitOffset: -3 });
    ids.colleaguePending = await entryRow(site.id, colleague, { status: 'pending_review', visitOffset: -2 });
    ids.mineBack = await entryRow(site.id, me, { status: 'needs_changes', reviewComment: 'Add the attendance number.', reviewer: admin, visitOffset: -5 });
    ids.mineWaiting = await entryRow(other.id, me, { status: 'pending_review', visitOffset: -1 });
    ids.colleagueApprovedVisit = await entryRow(site.id, colleague, { reviewer: admin, visitOffset: -4 });
    await db('field_metric_values').insert({ report_id: ids.colleagueApprovedVisit, metric_definition_id: attendance, value: 21 });
    ids.photoOld = await photoOf(ids.colleagueApprovedVisit, colleague, new Date(Date.now() - 86_400_000));
    ids.photoNew = await photoOf(ids.approvedStory, colleague, new Date());
    ids.pendingPhoto = await photoOf(ids.colleaguePending, colleague);
  });

  test('a project carries its exact point, address and indicators (retired ones left out)', async () => {
    const { body } = await get(me.cookie).expect(200);
    const p = body.projects.find((x) => x.id === site.id);
    assert.equal(p.exactLat, -9.431234);
    assert.equal(p.exactLon, 159.955678);
    assert.equal(p.address, 'Behind the market, White River');
    // The trigger keeps the public point at the exact one, rounded to 2 decimals.
    assert.equal(p.publicLat, -9.43);
    assert.equal(p.publicLon, 159.96);
    assert.deepEqual(p.indicators, [
      { metricId: await metricId('attendance'), label: 'Attendance', unit: 'people', valueType: 'integer', required: true, allowsRemovals: false },
      { metricId: await metricId('people_served'), label: p.indicators[1].label, unit: p.indicators[1].unit, valueType: p.indicators[1].valueType, required: false, allowsRemovals: false },
    ]);
    assert.equal(body.metricDefinitions.find((m) => m.id === ids.retiredMetric)?.retired, true);
    assert.deepEqual(body.projects.find((x) => x.id === other.id).indicators, []);
  });

  test('the photo strip holds the approved entries\' photos, newest first, and no waiting entry\'s', async () => {
    const { body } = await get(me.cookie).expect(200);
    const p = body.projects.find((x) => x.id === site.id);
    assert.deepEqual(p.photoIds, [ids.photoNew, ids.photoOld]);
  });

  test('entries: own waiting and sent-back, the project\'s approved, never a colleague\'s waiting one', async () => {
    const { body } = await get(me.cookie).expect(200);
    const byId = new Map(body.entries.map((e) => [e.id, e]));
    assert.ok(byId.has(ids.mineBack) && byId.has(ids.mineWaiting) && byId.has(ids.approvedStory) && byId.has(ids.colleagueApprovedVisit));
    assert.ok(!byId.has(ids.colleaguePending));
    const back = byId.get(ids.mineBack);
    assert.equal(back.mine, true);
    assert.equal(back.status, 'needs_changes');
    assert.equal(back.reviewComment, 'Add the attendance number.');
    assert.deepEqual(back.by, { name: 'Ana Field', initials: 'AF' });
    const story = byId.get(ids.approvedStory);
    assert.equal(story.mine, false);
    assert.deepEqual(story.by, { name: 'Ben Colleague Smith', initials: 'BS' });
    // A colleague's entry carries no staff-only words and no GPS.
    assert.ok(!('aboutName' in story) && !('reviewComment' in story));
    for (const e of body.entries) assert.ok(!('gps' in e) && !('gpsLat' in e));
    assert.deepEqual(byId.get(ids.colleagueApprovedVisit).numbers, [
      { metricId: await metricId('attendance'), label: 'Attendance', unit: 'people', valueType: 'integer', value: 21 },
    ]);
    assert.deepEqual(byId.get(ids.colleagueApprovedVisit).photoIds, [ids.photoOld]);
    assert.equal(body.olderOwnEntries, false);
    assert.equal(body.projects.find((x) => x.id === site.id).olderEntries, false);
    // Newest visit first.
    const dates = body.entries.map((e) => e.visitDate);
    assert.deepEqual(dates, [...dates].sort().reverse());
  });

  test('the author sees their own story subject; nobody else does', async () => {
    const { body } = await get(colleague.cookie).expect(200);
    assert.equal(body.entries.find((e) => e.id === ids.approvedStory).aboutName, 'Rose');
    // A colleague's own waiting entry is theirs to see.
    assert.ok(body.entries.some((e) => e.id === ids.colleaguePending && e.mine));
    // Another worker's sent-back entry is not on this phone.
    assert.ok(!body.entries.some((e) => e.id === ids.mineBack));
  });

  // The server's To do list (todoRows, 2f8b997) left the bootstrap in 2.2.0 (R46): the
  // phone builds To do from projects[].checkins and its own entries (field-client tests).
  test('no To do list: the check-ins of each type are there, each with the form it opens', async () => {
    const busy = await signedInCookie(['field']);
    const p = await project({
      members: [busy],
      rules: [
        { name: 'Monthly update', due: { entryDue: -2 } },
        { name: 'Quarterly photos', photos: 1, due: { photosLate: -40, photosSoon: 9 } },
        { name: 'Final story', schedule: 'once', entryType: 'story', due: { story: 12 } },
        { name: 'Far away', due: { far: 30 } },
      ],
    });
    const { body } = await get(busy.cookie).expect(200);
    assert.ok(!('todo' in body));
    const sent = body.projects.find((x) => x.id === p.id).checkins;
    assert.deepEqual(sent.map((c) => [c.ruleName, c.id, c.state]), [
      ['Quarterly photos', p.checkins.photosLate, 'overdue'],
      ['Monthly update', p.checkins.entryDue, 'overdue'],
      ['Quarterly photos', p.checkins.photosSoon, 'upcoming'],
      ['Final story', p.checkins.story, 'upcoming'],
    ]);
    // The form is the projects service's (checkinFormOf; Photos → Entry is theirs, R43).
    const forms = Object.fromEntries(sent.map((c) => [c.ruleName, c.form]));
    assert.deepEqual(forms, {
      'Monthly update': 'entry',
      'Quarterly photos': checkinFormOf({ entryType: 'visit', photosRequired: 1, reportRequired: false, metricIds: [] }),
      'Final story': 'story',
    });
  });

  test('language and text size follow the account (PUT /api/field/prefs, then the bootstrap)', async () => {
    const put = (body) => request.put('/api/field/prefs').set('Cookie', me.cookie).set('X-SRCA-Client', 'field').send(body);
    const saved = await put({ language: 'pis', textSize: 'large' }).expect(200);
    assert.equal(saved.body.applied, true);
    assert.equal(saved.body.language, 'pis');
    const { body } = await get(me.cookie).expect(200);
    assert.equal(body.user.prefs.language, 'pis');
    assert.equal(body.user.prefs.textSize, 'large');
    assert.ok(!Number.isNaN(Date.parse(body.user.prefs.updatedAt)));
  });

  test('caps: a project\'s approved entries and the worker\'s finished ones stop at 50; waiting and sent-back ones never do', async () => {
    const busy = await signedInCookie(['field']);
    const big = await project({ members: [busy, colleague] });
    for (let i = 0; i < 52; i += 1) await entryRow(big.id, colleague, { reviewer: admin, visitOffset: -1 - i });
    for (let i = 0; i < 53; i += 1) await entryRow(big.id, busy, { status: 'pending_review', visitOffset: -1 - i });
    for (let i = 0; i < 51; i += 1) await entryRow(big.id, busy, { status: 'rejected', visitOffset: -1 - i });
    const { body } = await get(busy.cookie).expect(200);
    const mine = body.entries.filter((e) => e.mine);
    assert.equal(mine.filter((e) => e.status === 'pending_review').length, 53);
    assert.equal(mine.filter((e) => e.status === 'rejected').length, 50);
    assert.equal(body.olderOwnEntries, true);
    assert.equal(body.entries.filter((e) => !e.mine && e.status === 'approved').length, 50);
    assert.equal(body.projects.find((p) => p.id === big.id).olderEntries, true);
    // The newest are kept.
    const approved = body.entries.filter((e) => !e.mine).map((e) => e.visitDate).sort();
    assert.equal(approved[0], addDays(today, -50));
  });

  test('a field user not on the project never gets its exact point or address', async () => {
    const stranger = await signedInCookie(['field']);
    await project({ members: [stranger] });
    const { body } = await get(stranger.cookie).expect(200);
    assert.ok(!body.projects.some((p) => p.id === site.id));
    assert.ok(!JSON.stringify(body).includes('White River'));
    assert.ok(!body.entries.some((e) => e.projectId === site.id));
  });
});
