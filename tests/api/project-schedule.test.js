// The project page's check-ins (Julian, 2026-12-02; they replace DECISIONS §72's one
// line): any number per project, each with a name, a type (Entry or Story, R21: an Entry
// has Photos needed; a page from before R21 posting Photos is taken as Entry), how
// often (once on a date, every week, 2 weeks, month or 3 months) and a starting day, all
// saved by the page's one Save. An edit keeps past check-ins on an earlier version of the
// rule, Remove keeps them too, every other check-in stays, an old schedule none of the
// five is kept "as now", and a viewer only reads them.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in an admin and a viewer with signedInCookie(), makes the
// accounts the service-level calls act as, reads the organization's "today"
// (staffToday()) and picks a school project type and the Malaita province. Tests post
// the project page's real form fields: basics() for the project and ckFields() for the
// Check-ins rows (ckAdd-n for a new row, ckId-n for a saved one, ckRemove-n to remove).
// Why it matters: each check-in row becomes a rule (project_checkin_rules) and its
// dated check-ins (checkins), which the field app turns into To do. Editing a rule must
// never rewrite what workers already sent, so a change makes a new version of the rule
// and leaves past check-ins on the old one.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
const checkins = await import('../../src/services/checkins.js');
const { SCHEDULE_CHOICES, checkinFormOf, createProjectRule, projectCheckins, staffToday, defaultCheckinName } = checkins;
const { createProject } = await import('../../src/services/projects.js');
const { signedInCookie, createUser } = await import('../helpers/auth.js');

const people = {};
let refs;
let today;
const daysFrom = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);

// A signed-in staff member plus their CSRF token, read from the session API.
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

let seq = 0;
// The project page's basic fields, valid by default: an active school project that
// started 70 days ago.
function basics(overrides = {}) {
  seq += 1;
  return {
    name: `Check-ins ${process.pid}-${seq}`,
    projectTypeId: String(refs.school.id),
    provinceId: String(refs.province.id),
    areaLabel: 'Auki area, Malaita',
    status: 'active',
    startDate: daysFrom(today, -70),
    progressMode: 'ongoing',
    ...overrides,
  };
}

/** The Check-ins rows as form fields, numbered from 1. */
function ckFields(rows) {
  const out = { checkinsSent: '1' };
  rows.forEach((r, i) => {
    const n = r.n ?? i + 1;
    if (r.id) out[`ckId-${n}`] = String(r.id);
    else out[`ckAdd-${n}`] = '1';
    out[`ckName-${n}`] = r.name ?? '';
    out[`ckType-${n}`] = r.type;
    out[`ckEvery-${n}`] = r.every;
    out[`ckStart-${n}`] = r.startOn;
    if (r.photos != null) out[`ckPhotos-${n}`] = String(r.photos);
    if (r.remove) out[`ckRemove-${n}`] = '1';
    if (r.inds) {
      out[`ckIndSent-${n}`] = '1';
      out[`ckIndMode-${n}`] = r.indMode ?? (r.inds === 'all' ? 'all' : 'pick');
      if (Array.isArray(r.inds)) out[`ckInd-${n}`] = r.inds.map(String);
      if (r.offer) out[`ckIndOffer-${n}`] = r.offer.map(String).join(',');
    }
  });
  return out;
}

// Create a project through + New project with these check-in rows; returns its id.
async function addViaPage(who, rows, overrides = {}) {
  const res = await form(who, '/admin/projects', { ...basics(overrides), ...ckFields(rows) });
  assert.equal(res.status, 303, `created (got ${res.status}: ${res.text?.match(/<div class="notice notice--error[\s\S]*?<\/div>/)?.[0] ?? ''})`);
  return Number(/\/admin\/projects\/(\d+)$/.exec(res.headers.location)[1]);
}

/** Save the page with the saved project's basics and these rows. */
async function saveViaPage(who, projectId, rows, overrides = {}) {
  const p = await db('projects').where({ id: projectId }).first();
  // The page always sends its ticked tags.
  const tag = (await db('project_tag_links').where({ project_id: projectId }).pluck('tag_id')).map(String);
  return form(who, `/admin/projects/${projectId}`, {
    ...basics({ name: p.name, status: p.status, startDate: p.start_date, ...overrides }),
    tag,
    expectedUpdatedAt: p.updated_at.toISOString(),
    ...ckFields(rows),
  });
}

/** The page's saved rows, ready to post back (change what a test needs). */
async function savedRows(projectId) {
  return (await projectCheckins(projectId)).rows.map((r) => ({ id: r.id, name: r.name, type: r.type, every: r.every, startOn: r.startOn }));
}

// The project's rules that are still in the plan (an edit or Remove sets is_active
// false on the old version).
const activeRules = (projectId) => db('project_checkin_rules').where({ project_id: projectId, is_active: true }).orderBy(['sort_order', 'id']).select('*');

before(async () => {
  people.admin = await session(['admin']);
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  people.editor = await session(['admin']);
  people.viewer = await session(['viewer']);
  people.adminUser = await createUser({ roles: ['admin'] });
  today = await staffToday();
  refs = {
    school: await db('project_types').where({ name: 'School / education' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
});

// The five "how often" choices, the two types (Entry, Story) and the defaults a new
// project gets.
describe('types and how often', () => {
  test('several check-ins of different types and a one-time one, in one Save', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.editor, [
      { name: '', type: 'entry', every: 'month', startOn: start },
      { name: 'Quarterly photos', type: 'entry', photos: 2, every: 'three_months', startOn: daysFrom(start, 14) },
      { name: '', type: 'story', every: 'once', startOn: daysFrom(today, 30) },
      { name: 'Weekly count', type: 'entry', every: 'week', startOn: daysFrom(today, 1) },
      // A page loaded before R21 still posts the old Photos type: an Entry asking for a photo.
      { name: '', type: 'photos', every: 'two_weeks', startOn: start },
    ]);
    const rules = await activeRules(id);
    assert.deepEqual(
      rules.map((r) => [r.name, r.entry_type, r.schedule, r.interval_count, r.photos_required, r.first_due_offset_days]),
      [
        ['Monthly update', 'visit', 'monthly', 1, 0, 0],
        ['Quarterly photos', 'visit', 'quarterly', 1, 2, 14],
        ['One-time story', 'story', 'once', 1, 0, 100],
        ['Weekly count', 'visit', 'weekly', 1, 0, 71],
        ['Update every 2 weeks', 'visit', 'weekly', 2, 1, 0],
      ],
    );
    assert.deepEqual(rules.map((r) => checkinFormOf(r)), ['entry', 'entry', 'story', 'entry', 'entry']);
    // Each has its check-ins (a new plan: back to the start), the one-time one on its day.
    const story = await db('checkins').where({ rule_id: rules[2].id }).pluck('due_date');
    assert.deepEqual(story, [daysFrom(today, 30)]);
    const monthly = await db('checkins').where({ rule_id: rules[0].id }).where('due_date', '<=', today).count({ n: '*' }).first();
    assert.ok(Number(monthly.n) >= 2, 'the monthly one has its past dates');

    // The page shows them back: types, how often, "On" for the one-time one.
    const res = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.match(res.text, /id="ckType-2" name="ckType-2"[^>]*>[\s\S]*?<option value="entry" selected>Entry<\/option>/);
    assert.doesNotMatch(res.text, /<option value="photos"/, 'no Photos type any more (R21)');
    assert.match(res.text, /id="ckPhotos-2" name="ckPhotos-2" type="number" min="0" max="20"[^>]*value="2"/);
    assert.match(res.text, /id="ckPhotos-5" name="ckPhotos-5" type="number" min="0" max="20"[^>]*value="1"/);
    assert.match(res.text, /id="ckEvery-3" name="ckEvery-3"[^>]*>[\s\S]*?<option value="once" selected>Once on a date<\/option>/);
    assert.match(res.text, /<label class="field__label" for="ckStart-3" data-ck-start-label>On<\/label>/);
    assert.match(res.text, /<label class="field__label" for="ckStart-1" data-ck-start-label>Starting<\/label>/);
    assert.match(res.text, new RegExp(`name="ckStart-3" type="date" value="${daysFrom(today, 30)}"`));
  });

  test('the five choices and the friendly names', () => {
    assert.deepEqual(Object.keys(SCHEDULE_CHOICES), ['once', 'week', 'two_weeks', 'month', 'three_months']);
    assert.deepEqual(
      Object.values(SCHEDULE_CHOICES).map((c) => c.label),
      ['Once on a date', 'Every week', 'Every 2 weeks', 'Every month', 'Every 3 months'],
    );
    assert.equal(defaultCheckinName('entry', 'month'), 'Monthly update');
    assert.equal(defaultCheckinName('photos', 'three_months'), 'Update every 3 months', 'the old Photos type reads as Entry (R21)');
    assert.equal(defaultCheckinName('story', 'once'), 'One-time story');
  });

  test('the type is read from the rule: Story, else Entry; the old plans\' photo check-ins are Entry (R21)', () => {
    const r = (entryType, photosRequired, reportRequired = false, metricIds = []) => checkinFormOf({ entryType, photosRequired, reportRequired, metricIds });
    assert.equal(r('visit', 2), 'entry', 'Installation photos: an Entry that asks for 2 photos');
    assert.equal(r('visit', 1), 'entry', 'Quarterly photo');
    assert.equal(r('visit', 1, false, [7]), 'entry', 'Monthly check-in: a photo and attendance');
    assert.equal(r('visit', 1, true), 'entry', 'a photo and a written report');
    assert.equal(r('visit', 0), 'entry');
    assert.equal(r('people_served', 1), 'entry');
    assert.equal(r('business_metrics', 0), 'entry');
    assert.equal(r('story', 1), 'story');
    // The view's row shape too (bootstrap and lists read v_checkins).
    assert.equal(checkinFormOf({ entry_type: 'visit', photos_required: 1, report_required: false, metric_definition_ids: [] }), 'entry');
    assert.equal(checkinFormOf({ entry_type: 'story', photos_required: 0 }), 'story');
  });

  test('createProject (Data, the board, the loader) starts with one Monthly update Entry', async () => {
    const out = await createProject(
      { name: `Service ${process.pid}`, projectTypeId: refs.school.id, provinceId: refs.province.id, areaLabel: 'Honiara', status: 'planned', startDate: today, isPublished: false, isExample: false },
      { user: people.adminUser },
    );
    const rules = await activeRules(out.project.id);
    assert.equal(rules.length, 1);
    assert.equal(rules[0].id, out.scheduleRuleId);
    assert.deepEqual([rules[0].name, rules[0].entry_type, rules[0].schedule, rules[0].photos_required], ['Monthly update', 'visit', 'monthly', 0]);
  });

  test('without JavaScript, the blank "+ Add a check-in" row is added once it has a name', async () => {
    const id = await addViaPage(people.editor, [{ type: 'entry', every: 'month', startOn: daysFrom(today, -70) }]);
    const shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    // The blank row is numbered after the saved ones and carries no "add" mark.
    assert.match(shown.text, /<details class="proj-ck-add" data-ck-add-details>[\s\S]*name="ckName-2"[\s\S]*<\/details>/);
    assert.doesNotMatch(shown.text, /name="ckAdd-2"/);
    const saved = await savedRows(id);
    const blank = { 'ckName-2': '', 'ckType-2': 'entry', 'ckEvery-2': 'month', 'ckStart-2': today };
    const p = await db('projects').where({ id }).first();
    const tag = (await db('project_tag_links').where({ project_id: id }).pluck('tag_id')).map(String);
    const base = { ...basics({ name: p.name, startDate: p.start_date }), tag, ...ckFields(saved) };
    let res = await form(people.editor, `/admin/projects/${id}`, { ...base, ...blank, expectedUpdatedAt: p.updated_at.toISOString() });
    assert.equal(res.status, 303);
    assert.equal((await activeRules(id)).length, 1, 'left empty, it is not added');
    const fresh = await db('projects').where({ id }).first();
    res = await form(people.editor, `/admin/projects/${id}`, { ...base, ...blank, 'ckName-2': 'Term story', 'ckType-2': 'story', 'ckEvery-2': 'once', expectedUpdatedAt: fresh.updated_at.toISOString() });
    assert.equal(res.status, 303);
    assert.deepEqual((await activeRules(id)).map((r) => [r.name, r.entry_type, r.schedule]), [['Monthly update', 'visit', 'monthly'], ['Term story', 'story', 'once']]);
  });

  test('a new project page sent without check-ins gets the Monthly update too', async () => {
    const res = await form(people.editor, '/admin/projects', basics());
    assert.equal(res.status, 303);
    const id = Number(/(\d+)$/.exec(res.headers.location)[1]);
    assert.deepEqual((await activeRules(id)).map((r) => r.name), ['Monthly update']);
  });
});

// An edit never rewrites history: past check-ins stay on an earlier, inactive version
// of the rule, and only upcoming ones are re-dated.
describe('editing keeps the past', () => {
  test('changing one check-in\'s type keeps its past check-ins on an earlier version; the others stay as they are', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.editor, [
      { type: 'entry', every: 'month', startOn: start },
      { type: 'entry', every: 'week', startOn: start },
    ]);
    const [monthly, weekly] = await activeRules(id);
    const pastIds = await db('checkins').where({ rule_id: monthly.id }).where('due_date', '<=', today).orderBy('due_date').pluck('id');
    assert.ok(pastIds.length >= 2);
    const weeklyBefore = await db('checkins').where({ rule_id: weekly.id }).orderBy('id').pluck('id');

    const rows = await savedRows(id);
    rows[0].type = 'story';
    const res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 303, res.text?.slice(0, 200));

    const after = await activeRules(id);
    assert.deepEqual(after.map((r) => r.id), [monthly.id, weekly.id], 'both stay active, the edited one keeps its id');
    assert.equal(after[0].entry_type, 'story');
    assert.equal(after[0].name, 'Monthly story', 'the untouched friendly name follows the type');
    assert.equal(checkinFormOf(after[0]), 'story');
    // The past moved onto an inactive earlier version that still asks what it asked.
    const earlier = await db('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').whereIn('c.id', pastIds).select('r.id', 'r.is_active', 'r.photos_required', 'r.name');
    assert.ok(earlier.every((r) => r.id !== monthly.id && !r.is_active && r.photos_required === 0 && r.name === 'Monthly update'));
    const tracked = await db('v_checkins').whereIn('id', pastIds).pluck('is_tracked');
    assert.ok(tracked.every(Boolean), 'and they still count');
    assert.deepEqual(await db('checkins').where({ rule_id: weekly.id }).orderBy('id').pluck('id'), weeklyBefore, 'the weekly one is untouched');
    const audits = await db('audit_log').where({ action: 'checkin_rule.update' }).whereIn('entity_id', [String(monthly.id), String(weekly.id)]).pluck('entity_id');
    assert.deepEqual(audits, [String(monthly.id)]);
  });

  test('changing how often or the day only re-dates upcoming check-ins; past ones keep their dates', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.editor, [{ type: 'entry', every: 'month', startOn: start }]);
    const [rule] = await activeRules(id);
    const past = await db('checkins').where({ rule_id: rule.id }).where('due_date', '<=', today).orderBy('due_date').select('id', 'due_date');
    const rows = await savedRows(id);
    rows[0].every = 'two_weeks';
    rows[0].startOn = daysFrom(start, 3);
    assert.equal((await saveViaPage(people.editor, id, rows)).status, 303);
    const [after] = await activeRules(id);
    assert.deepEqual([after.schedule, after.interval_count, after.first_due_offset_days, after.name], ['weekly', 2, 3, 'Update every 2 weeks']);
    const pastAfter = await db('checkins').whereIn('id', past.map((c) => c.id)).orderBy('due_date').select('id', 'due_date');
    assert.deepEqual(pastAfter, past);
    const upcoming = await db('checkins').where({ rule_id: rule.id }).where('due_date', '>', today).pluck('due_date');
    assert.ok(upcoming.length >= 2 && upcoming.every((d) => (Date.parse(d) - Date.parse(daysFrom(start, 3))) % (14 * 86400e3) === 0));
  });

  test('saving the same rows again changes nothing', async () => {
    const id = await addViaPage(people.editor, [
      { type: 'entry', every: 'month', startOn: daysFrom(today, -70) },
      { name: 'After photos', type: 'entry', photos: 2, every: 'once', startOn: daysFrom(today, 10) },
    ]);
    const before = await db('project_checkin_rules').where({ project_id: id }).orderBy('id').select('id', 'updated_at', 'is_active');
    const res = await saveViaPage(people.editor, id, await savedRows(id));
    assert.equal(res.status, 303);
    const after = await db('project_checkin_rules').where({ project_id: id }).orderBy('id').select('id', 'updated_at', 'is_active');
    assert.deepEqual(after, before);
    const flash = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.match(flash.text, /No changes: everything was already saved/);
  });

  test('a one-time check-in nobody sent moves with its day (the same check-in)', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Before photos', type: 'entry', photos: 1, every: 'once', startOn: daysFrom(today, 5) }]);
    const [rule] = await activeRules(id);
    const [c] = await db('checkins').where({ rule_id: rule.id }).select('id', 'due_date');
    const rows = await savedRows(id);
    rows[0].startOn = daysFrom(today, 9);
    assert.equal((await saveViaPage(people.editor, id, rows)).status, 303);
    assert.deepEqual(await db('checkins').where({ rule_id: rule.id }).select('id', 'due_date'), [{ id: c.id, due_date: daysFrom(today, 9) }]);
  });

  test('a one-time check-in field staff sent: only its name can change, and the page says so', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Opening day', type: 'entry', every: 'once', startOn: daysFrom(today, -70) }]);
    const [rule] = await activeRules(id);
    const [c] = await db('checkins').where({ rule_id: rule.id }).select('id');
    const worker = await createUser({ roles: ['field'] });
    const reportId = randomUUID();
    await db('field_reports').insert({ id: reportId, project_id: id, entry_type: 'visit', submitted_by: worker.id, device_created_at: new Date(), visit_date: today, gps_status: 'skipped', status: 'pending_review', client_app_version: 'test' });
    await db('field_report_checkins').insert({ report_id: reportId, checkin_id: c.id });
    const shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.match(shown.text, /Field staff sent it, so only its name can change/);
    assert.doesNotMatch(shown.text, /id="ckType-1"/, 'its type and day are words, not controls');

    const rows = await savedRows(id);
    rows[0].startOn = daysFrom(today, -60);
    const refused = await saveViaPage(people.editor, id, rows);
    assert.equal(refused.status, 422);
    assert.match(refused.text, /href="#ckStart-1">Field staff already sent this one-time check-in/);
    rows[0].startOn = daysFrom(today, -70);
    rows[0].name = 'Opening day visit';
    assert.equal((await saveViaPage(people.editor, id, rows)).status, 303);
    assert.equal((await activeRules(id))[0].name, 'Opening day visit');

    // The page sends it as sent (ckDone): its name only, so moving the project's start
    // past its day still saves, and its sent check-in stays where it was.
    const p = await db('projects').where({ id }).first();
    const tag = (await db('project_tag_links').where({ project_id: id }).pluck('tag_id')).map(String);
    const moved = await form(people.editor, `/admin/projects/${id}`, {
      ...basics({ name: p.name, startDate: daysFrom(today, -60) }),
      tag,
      expectedUpdatedAt: p.updated_at.toISOString(),
      ...ckFields([{ id: rule.id, name: 'Opening day', type: 'entry', every: 'once', startOn: daysFrom(today, -70) }]),
      'ckDone-1': '1',
    });
    assert.equal(moved.status, 303, moved.text?.match(/<div class="notice notice--error[\s\S]*?<\/div>/)?.[0]);
    const after = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([after.name, after.is_active, after.schedule], ['Opening day', true, 'once']);
    assert.deepEqual(await db('checkins').where({ rule_id: rule.id }).pluck('id'), [c.id]);
    assert.equal((await db('checkins').where({ id: c.id }).first()).due_date, daysFrom(today, -70));
  });

  test('a rule\'s other asks (an old plan\'s photos and numbers) stay while its type stays, and the page names them', async () => {
    const id = await addViaPage(people.editor, [{ type: 'entry', every: 'month', startOn: daysFrom(today, -70) }]);
    const attendance = await db('metric_definitions').where({ key: 'attendance' }).first('id');
    const { rule } = await createProjectRule(id, { name: 'Monthly check-in', entryType: 'visit', schedule: 'monthly', photosRequired: 1, metricIds: [attendance.id] }, { user: people.adminUser });
    const counted = await createProjectRule(id, { name: 'Households helped', entryType: 'people_served', schedule: 'quarterly' }, { user: people.adminUser });
    const shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    // R21: the photo is its Photos needed field now; the rest is named.
    // Its own numbers are its indicator picker's choice now (per-check-in indicators).
    assert.match(shown.text, /name="ckIndMode-2" value="auto"/);
    assert.match(shown.text, new RegExp(`id="ckInd-2-${attendance.id}" name="ckInd-2" value="${attendance.id}" checked`));
    assert.match(shown.text, /id="ckPhotos-2" name="ckPhotos-2" type="number"[^>]*value="1"/);
    assert.match(shown.text, /Also asks for people served\./);
    const rows = await savedRows(id);
    assert.deepEqual(rows.map((r) => r.type), ['entry', 'entry', 'entry']);
    rows[1].every = 'week';
    rows[2].name = 'People helped';
    assert.equal((await saveViaPage(people.editor, id, rows)).status, 303);
    const kept = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([kept.schedule, kept.photos_required, kept.name], ['weekly', 1, 'Monthly check-in']);
    assert.deepEqual(await db('project_checkin_rule_metrics').where({ rule_id: rule.id }).pluck('metric_definition_id'), [attendance.id]);
    const people2 = await db('project_checkin_rules').where({ id: counted.rule.id }).first();
    assert.deepEqual([people2.entry_type, people2.name], ['people_served', 'People helped']);
  });

  test('an old schedule none of the five (yearly) is offered "as now" and kept', async () => {
    const id = await addViaPage(people.editor, []);
    await createProjectRule(id, { name: 'Yearly report', entryType: 'visit', schedule: 'yearly' }, { user: people.adminUser });
    const rows = await savedRows(id);
    assert.equal(rows[0].every, 'current');
    const shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.match(shown.text, /<option value="current" selected>As now: yearly<\/option>/);
    rows[0].name = 'Yearly report (all)';
    assert.equal((await saveViaPage(people.editor, id, rows)).status, 303);
    const [rule] = await activeRules(id);
    assert.deepEqual([rule.schedule, rule.name], ['yearly', 'Yearly report (all)']);
  });
});

// Remove ends a rule but keeps its past check-ins (they may hold entries), and a page
// that did not send the Check-ins section changes nothing.
describe('removing', () => {
  test('Remove ends one check-in and keeps its past check-ins; the rest stay in the plan', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.editor, [
      { type: 'entry', every: 'month', startOn: start },
      { name: 'Weekly count', type: 'entry', every: 'week', startOn: start },
      { type: 'entry', photos: 1, every: 'three_months', startOn: start },
    ]);
    const [monthly, weekly, photos] = await activeRules(id);
    const past = await db('checkins').where({ rule_id: weekly.id }).where('due_date', '<=', today).pluck('id');
    assert.ok(past.length >= 5);
    const rows = await savedRows(id);
    rows[1].remove = true;
    const res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 303);
    const flash = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.match(flash.text, /“Weekly count” was removed; its past check-ins are kept\./);
    assert.deepEqual((await activeRules(id)).map((r) => r.id), [monthly.id, photos.id], 'the others stay active');
    const gone = await db('project_checkin_rules').where({ id: weekly.id }).first();
    assert.equal(gone.is_active, false);
    const kept = await db('v_checkins').whereIn('id', past).select('is_tracked');
    assert.equal(kept.length, past.length, 'its past check-ins stay');
    assert.ok(kept.every((r) => r.is_tracked), 'and still count');
    const upcoming = await db('checkins').where({ rule_id: weekly.id }).where('due_date', '>', today).count({ n: '*' }).first();
    assert.equal(Number(upcoming.n), 0, 'its upcoming ones nobody sent are gone');
    assert.ok(await db('audit_log').where({ action: 'checkin_rule.delete', entity_id: String(weekly.id) }).first());
    assert.doesNotMatch(flash.text, /name="ckName-\d+"[^>]*value="Weekly count"/, 'the page no longer lists it');
  });

  test('every check-in may go; the page then says workers are not asked', async () => {
    const id = await addViaPage(people.editor, [{ type: 'entry', every: 'month', startOn: daysFrom(today, -70) }]);
    const rows = await savedRows(id);
    rows[0].remove = true;
    assert.equal((await saveViaPage(people.editor, id, rows)).status, 303);
    assert.equal((await activeRules(id)).length, 0);
    const shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.match(shown.text, /<p class="muted proj-cks__empty" data-ck-empty>No check-ins/);
  });

  test('a page that does not send the section leaves the check-ins alone', async () => {
    const id = await addViaPage(people.editor, [
      { type: 'entry', every: 'month', startOn: daysFrom(today, -70) },
      { type: 'story', every: 'once', startOn: daysFrom(today, 3) },
    ]);
    const p = await db('projects').where({ id }).first();
    const res = await form(people.editor, `/admin/projects/${id}`, { ...basics({ name: 'Renamed only' }), expectedUpdatedAt: p.updated_at.toISOString() });
    assert.equal(res.status, 303);
    assert.equal((await activeRules(id)).length, 2);
  });
});

// Rows the page refuses, each with its message on the row itself and nothing saved.
describe('refusals', () => {
  test('a day before the project starts, a wrong type or how often: 422 on the row, nothing saved', async () => {
    const id = await addViaPage(people.editor, [{ type: 'entry', every: 'month', startOn: daysFrom(today, -70) }]);
    const rows = await savedRows(id);
    const early = await saveViaPage(people.editor, id, [...rows, { type: 'photos', every: 'once', startOn: daysFrom(today, -71) }]);
    assert.equal(early.status, 422);
    assert.match(early.text, /href="#ckStart-2">Choose a day on or after the project&#39;s start/);
    assert.match(early.text, /id="ckStart-2" name="ckStart-2" type="date" value="[^"]*" data-ck-start aria-invalid="true"/);
    const odd = await saveViaPage(people.editor, id, [...rows, { type: 'video', every: 'yearly', startOn: today }]);
    assert.equal(odd.status, 422);
    assert.match(odd.text, /href="#ckType-2">Choose Entry or Story/);
    assert.match(odd.text, /href="#ckEvery-2">Choose how often/);
    assert.equal((await activeRules(id)).length, 1, 'nothing was added');
  });

  test('a new one-time check-in on a day already past, on an active project: 422 on its row (it would never be asked)', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Weekly visit', type: 'entry', every: 'week', startOn: daysFrom(today, -70) }]);
    const rows = await savedRows(id);
    const past = await saveViaPage(people.editor, id, [...rows, { name: 'Before photos', type: 'photos', every: 'once', startOn: daysFrom(today, -3) }]);
    assert.equal(past.status, 422);
    assert.match(past.text, /href="#ckStart-2">Choose today \([^)]*\) or a later day/);
    assert.equal((await activeRules(id)).length, 1, 'nothing was added');
    // A repeating check-in made one-time on a past day: the same.
    const made = await saveViaPage(people.editor, id, [{ ...rows[0], every: 'once', startOn: daysFrom(today, -3) }]);
    assert.equal(made.status, 422);
    assert.match(made.text, /href="#ckStart-1">Choose today/);
    assert.equal((await activeRules(id))[0].schedule, 'weekly');
    // Today is asked today.
    const ok = await saveViaPage(people.editor, id, [...rows, { name: 'Before photos', type: 'photos', every: 'once', startOn: today }]);
    assert.equal(ok.status, 303);
    const added = (await activeRules(id)).find((r) => r.name === 'Before photos');
    assert.deepEqual(await db('checkins').where({ rule_id: added.id }).pluck('due_date'), [today]);
    // A planned project asks nothing yet: its past one-time days are written when it starts.
    const planned = await addViaPage(people.editor, [{ name: 'Opening', type: 'entry', every: 'once', startOn: daysFrom(today, -70) }], { status: 'planned' });
    const rowsP = await savedRows(planned);
    const started = await saveViaPage(people.editor, planned, [...rowsP, { name: 'Before photos', type: 'photos', every: 'once', startOn: daysFrom(today, -3) }], { status: 'active' });
    assert.equal(started.status, 303, started.text?.match(/<div class="notice notice--error[\s\S]*?<\/div>/)?.[0]);
    const before = (await activeRules(planned)).find((r) => r.name === 'Before photos');
    assert.deepEqual(await db('checkins').where({ rule_id: before.id }).pluck('due_date'), [daysFrom(today, -3)], 'written when the project started');
  });

  test('a check-in removed meanwhile (someone else): 409, reload', async () => {
    const id = await addViaPage(people.editor, [{ type: 'entry', every: 'month', startOn: daysFrom(today, -70) }]);
    const rows = await savedRows(id);
    await db.transaction((trx) => checkins.deleteProjectRule(rows[0].id, { trx, user: people.adminUser }));
    const res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 409);
    assert.match(res.text, /Reload/);
  });

  test('at most 20 check-ins', async () => {
    const id = await addViaPage(people.editor, []);
    const many = Array.from({ length: 21 }, () => ({ type: 'entry', every: 'month', startOn: daysFrom(today, -70) }));
    const res = await saveViaPage(people.editor, id, many);
    assert.equal(res.status, 422);
    assert.match(res.text, /at most 20 check-ins/);
  });

  test('moving the start past a check-in\'s stop date: remove it, or keep the start', async () => {
    const id = await addViaPage(people.editor, [{ type: 'entry', every: 'month', startOn: daysFrom(today, -70) }]);
    const { rule } = await createProjectRule(id, { name: 'Early visits', entryType: 'visit', schedule: 'weekly', endDate: daysFrom(today, -50) }, { user: people.adminUser });
    const rows = await savedRows(id);
    const later = daysFrom(today, -40);
    const moved = rows.map((r) => ({ ...r, startOn: r.startOn < later ? later : r.startOn }));
    const refused = await saveViaPage(people.editor, id, moved, { startDate: later });
    assert.equal(refused.status, 422);
    assert.match(refused.text, /The check-in “Early visits” stops on/);
    moved[1].remove = true;
    const ok = await saveViaPage(people.editor, id, moved, { startDate: later });
    assert.equal(ok.status, 303, ok.text?.slice(0, 200));
    // Out of the plan (deleted outright: it never had a check-in to keep).
    const gone = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.ok(!gone || gone.is_active === false);
    const [kept] = await activeRules(id);
    assert.equal(kept.start_date, later);
  });

  test('a viewer reads the check-ins but cannot save them', async () => {
    const id = await addViaPage(people.editor, [{ type: 'entry', photos: 1, every: 'three_months', startOn: daysFrom(today, -70) }]);
    const res = await page(people.viewer, `/admin/projects/${id}`).expect(200);
    assert.match(res.text, /<fieldset class="proj-form__all" disabled>/);
    assert.match(res.text, /name="ckName-1"[^>]*value="Update every 3 months"/);
    assert.doesNotMatch(res.text, /name="ckRemove-|\+ Add a check-in|data-ck-template/);
    const rows = await savedRows(id);
    rows[0].remove = true;
    const refused = await saveViaPage(people.viewer, id, rows);
    assert.equal(refused.status, 403);
    assert.equal((await activeRules(id)).length, 1);
  });
});

// The "what workers are asked now" summary on the page, built from the same rules the
// field app reads.
describe('what workers are asked now', () => {
  test('one line per check-in: late first, then due, then next', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.editor, [
      { name: 'Weekly count', type: 'entry', every: 'week', startOn: start },
      { name: 'Final story', type: 'story', every: 'once', startOn: daysFrom(today, 40) },
      { name: 'Opening photos', type: 'entry', photos: 1, every: 'once', startOn: today },
    ]);
    const { asked } = await projectCheckins(id);
    assert.deepEqual(asked.map((a) => [a.kind, a.name]), [
      ['late', 'Weekly count'],
      ['due', 'Opening photos'],
      ['next', 'Final story'],
    ]);
    assert.equal(asked[2].dueDate, daysFrom(today, 40));
    const shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.match(shown.text, /<strong>Late:<\/strong> Weekly count, due /);
    assert.match(shown.text, /<strong>Next:<\/strong> Final story, due /);
  });

  test('a planned project asks nothing yet', async () => {
    const id = await addViaPage(people.editor, [{ type: 'entry', every: 'month', startOn: today }], { status: 'planned', startDate: today });
    const shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.match(shown.text, /workers are asked once the project is Active/);
  });
});

// Per-check-in indicators (2026-12-03): an Entry check-in asks for all the indicators in
// What workers report, or only the ones ticked on its row ("Only these"), saved as the
// rule's own list (project_checkin_rule_metrics).
describe('indicators for each check-in', () => {
  const metric = async (key) => Number((await db('metric_definitions').where({ key }).first('id')).id);
  const ownList = async (ruleId) => (await db('project_checkin_rule_metrics').where({ rule_id: ruleId }).orderBy('metric_definition_id').pluck('metric_definition_id')).map(Number);

  test('each check-in keeps its own choice; All saves no list; the page shows the choice back', async () => {
    const [att, served] = [await metric('attendance'), await metric('people_served')];
    const start = daysFrom(today, -70);
    const inds = { indicatorsSent: '1', ind: [String(att), String(served)] };
    const id = await addViaPage(
      people.admin,
      [
        { name: 'Attendance count', type: 'entry', every: 'month', startOn: start, inds: [att] },
        { name: 'Full update', type: 'entry', every: 'three_months', startOn: start, inds: 'all' },
      ],
      inds,
    );
    const [a, b] = await activeRules(id);
    assert.deepEqual(await ownList(a.id), [att]);
    assert.deepEqual(await ownList(b.id), []);
    const shown = await page(people.admin, `/admin/projects/${id}`).expect(200);
    // Checkboxes only (no All / Only these radios): an "all" check-in has every box ticked.
    assert.doesNotMatch(shown.text, /type="radio"[^>]*name="ckIndMode-/);
    assert.match(shown.text, new RegExp(`id="ckInd-1-${att}" name="ckInd-1" value="${att}" checked`));
    assert.match(shown.text, new RegExp(`id="ckInd-1-${served}" name="ckInd-1" value="${served}">`));
    assert.match(shown.text, new RegExp(`id="ckInd-2-${att}" name="ckInd-2" value="${att}" checked`));
    assert.match(shown.text, new RegExp(`id="ckInd-2-${served}" name="ckInd-2" value="${served}" checked`));

    // Switching the first to All and the second to people served only.
    const rows = await savedRows(id);
    rows[0].inds = 'all';
    rows[1].inds = [served];
    const res = await saveViaPage(people.admin, id, rows, inds);
    assert.equal(res.status, 303);
    const [a2, b2] = await activeRules(id);
    assert.deepEqual(await ownList(a2.id), []);
    assert.deepEqual(await ownList(b2.id), [served]);
    // A Save that leaves the choices alone changes nothing.
    const again = (await savedRows(id)).map((r, i) => ({ ...r, inds: i === 0 ? 'all' : [served] }));
    const before = (await activeRules(id)).map((r) => r.id);
    assert.equal((await saveViaPage(people.admin, id, again, inds)).status, 303);
    assert.deepEqual((await activeRules(id)).map((r) => r.id), before);
  });

  test('review F1: an older plan\'s people-served check-in shows its whole list, keeps it on an untouched Save, and saves a new pick', async () => {
    const [att, served] = [await metric('attendance'), await metric('people_served')];
    const id = await addViaPage(people.admin, [], { indicatorsSent: '1', ind: [String(att), String(served)] });
    const { rule } = await createProjectRule(id, { name: 'Households helped', entryType: 'people_served', schedule: 'monthly', metricIds: [att] }, { user: people.adminUser });
    const shown = await page(people.admin, `/admin/projects/${id}`).expect(200);
    // Its own attendance plus its type's people served, as the phone asks.
    assert.match(shown.text, new RegExp(`id="ckInd-1-${att}" name="ckInd-1" value="${att}" checked`));
    assert.match(shown.text, new RegExp(`id="ckInd-1-${served}" name="ckInd-1" value="${served}" checked`));
    const inds = { indicatorsSent: '1', ind: [String(att), String(served)] };
    // Saved as shown: nothing changes.
    const same = (await savedRows(id)).map((r) => ({ ...r, inds: [att, served] }));
    assert.equal((await saveViaPage(people.admin, id, same, inds)).status, 303);
    const [kept] = await activeRules(id);
    assert.deepEqual([Number(kept.id), kept.entry_type], [Number(rule.id), 'people_served']);
    // "Only these: people served" is saved (it was dropped before: the type's own number).
    const pick = (await savedRows(id)).map((r) => ({ ...r, inds: [served] }));
    assert.equal((await saveViaPage(people.admin, id, pick, inds)).status, 303);
    const [now] = await activeRules(id);
    assert.equal(now.entry_type, 'visit');
    assert.deepEqual(await ownList(now.id), [served]);
    const back = (await page(people.admin, `/admin/projects/${id}`).expect(200)).text;
    assert.match(back, new RegExp(`id="ckInd-1-${served}" name="ckInd-1" value="${served}" checked`));
    assert.match(back, new RegExp(`id="ckInd-1-${att}" name="ckInd-1" value="${att}">`));
  });

  test('"Only these" needs at least one, and only indicators ticked in What workers report', async () => {
    const [att, served] = [await metric('attendance'), await metric('people_served')];
    const start = daysFrom(today, -70);
    const none = await form(people.admin, '/admin/projects', {
      ...basics({ indicatorsSent: '1', ind: [String(att)] }),
      ...ckFields([{ name: 'Empty pick', type: 'entry', every: 'month', startOn: start, inds: [] }]),
    });
    assert.equal(none.status, 422);
    assert.match(none.text, /Tick at least one indicator/);
    const stray = await form(people.admin, '/admin/projects', {
      ...basics({ indicatorsSent: '1', ind: [String(att)] }),
      ...ckFields([{ name: 'Stray pick', type: 'entry', every: 'month', startOn: start, inds: [served] }]),
    });
    assert.equal(stray.status, 422);
    assert.match(stray.text, /Choose indicators ticked in What workers report/);
  });

  test('checkbox-only picker (auto): every box ticked saves as all, fewer as that list, none is refused', async () => {
    const [att, served] = [await metric('attendance'), await metric('people_served')];
    const start = daysFrom(today, -70);
    const inds = { indicatorsSent: '1', ind: [String(att), String(served)] };
    const id = await addViaPage(
      people.admin,
      [
        { name: 'Everything', type: 'entry', every: 'month', startOn: start, inds: [att, served], indMode: 'auto' },
        { name: 'Attendance only', type: 'entry', every: 'month', startOn: start, inds: [att], indMode: 'auto' },
      ],
      inds,
    );
    const [a, b] = await activeRules(id);
    assert.deepEqual(await ownList(a.id), []);
    assert.deepEqual(await ownList(b.id), [att]);
    const none = await form(people.admin, '/admin/projects', {
      ...basics(inds),
      ...ckFields([{ name: 'Nothing ticked', type: 'entry', every: 'month', startOn: start, inds: [], indMode: 'auto' }]),
    });
    assert.equal(none.status, 422);
    assert.match(none.text, /Tick at least one indicator for this check-in/);
    // A project with no indicators yet: nothing to tick, so it is "all".
    const bare = await addViaPage(people.admin, [{ name: 'No numbers yet', type: 'entry', every: 'month', startOn: start, inds: [], indMode: 'auto' }], { indicatorsSent: '1' });
    const [c] = await activeRules(bare);
    assert.deepEqual(await ownList(c.id), []);
  });

  test('review of 78b854f: an untouched own list covering every indicator stays a list; a new indicator typed and saved with the page leaves an "all" check-in all', async () => {
    const [att, served] = [await metric('attendance'), await metric('people_served')];
    const start = daysFrom(today, -70);
    const inds = { indicatorsSent: '1', ind: [String(att), String(served)] };
    const id = await addViaPage(
      people.admin,
      [
        { name: 'Own list', type: 'entry', every: 'month', startOn: start, inds: [att, served] },
        { name: 'Everything', type: 'entry', every: 'month', startOn: start, inds: 'all' },
      ],
      inds,
    );
    const [a] = await activeRules(id);
    assert.deepEqual((await ownList(a.id)).sort(), [att, served].sort());
    // Finding 1: the page shows the list (every box ticked) and is saved untouched.
    const untouched = (await savedRows(id)).map((r) => ({ ...r, inds: [att, served], indMode: 'auto', offer: [att, served] }));
    assert.equal((await saveViaPage(people.admin, id, untouched, inds)).status, 303);
    const [a1] = await activeRules(id);
    assert.equal(Number(a1.id), Number(a.id), 'an untouched Save leaves the own list exactly as saved');
    assert.deepEqual((await ownList(a1.id)).sort(), [att, served].sort());
    const label = `Typed with the page ${Date.now()}`;
    const rows = (await savedRows(id)).map((r) => ({ ...r, inds: [att, served], indMode: 'auto', offer: [att, served] }));
    // Finding 2: a new indicator typed in + Add a new indicator, created by this Save; the
    // check-ins had no box for it.
    const res = await saveViaPage(people.admin, id, rows, { ...inds, 'newIndLabel-1': label, 'newIndUnit-1': 'things' });
    assert.equal(res.status, 303, res.text?.match(/<div class="notice notice--error[\s\S]*?<\/div>/)?.[0]);
    const [a2, b2] = await activeRules(id);
    assert.equal(Number(a2.id), Number(a.id), 'the own-list check-in is left exactly as saved');
    assert.deepEqual((await ownList(a2.id)).sort(), [att, served].sort());
    assert.deepEqual(await ownList(b2.id), [], 'the "all" check-in stays all, so it asks for the new indicator too');
  });

  // DECISIONS §164 (picker minors from the reviews of PR #22 and #25).
  test('§164 a: a retired indicator in an own list is left out of the comparison; the list never becomes "all"', async () => {
    const att = await metric('attendance');
    const [r] = await db('metric_definitions').insert({ key: `retired_ck_${process.pid}_${Date.now()}`, unit: 'things', value_type: 'integer', aggregation: 'sum', period: 'all_time' }).returning('id');
    const retired = Number(r.id);
    const inds = { indicatorsSent: '1', ind: [String(att)] };
    const id = await addViaPage(people.admin, [], inds);
    const { rule } = await createProjectRule(id, { name: 'Attendance and an old one', entryType: 'visit', schedule: 'monthly', metricIds: [att, retired] }, { user: people.adminUser });
    await db('metric_definitions').where({ id: retired }).update({ retired_at: db.fn.now() });
    // The page has no box for the retired one: it posts the list back as [attendance],
    // every box it offered ticked. Before §164 that was "all".
    const rows = (await savedRows(id)).map((r) => ({ ...r, inds: [att], indMode: 'auto', offer: [att] }));
    assert.equal((await saveViaPage(people.admin, id, rows, inds)).status, 303);
    const [kept] = await activeRules(id);
    assert.equal(Number(kept.id), Number(rule.id), 'left exactly as saved (no new version)');
    assert.deepEqual(await ownList(kept.id), [att, retired].sort((x, y) => x - y));
  });

  test('§164 b, c: a box the own list keeps outside What workers report is drawn, and a ticked one stops "all" dropping it', async () => {
    const [att, served, employees] = [await metric('attendance'), await metric('people_served'), await metric('employees')];
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.admin, [{ name: 'Attendance and jobs', type: 'entry', every: 'month', startOn: start, inds: [att, employees] }], { indicatorsSent: '1', ind: [String(att), String(employees)] });
    // Employees leaves What workers report; the check-in keeps it on its list.
    const inds = { indicatorsSent: '1', ind: [String(att)] };
    assert.equal((await saveViaPage(people.admin, id, (await savedRows(id)).map((r) => ({ ...r, inds: [att, employees], indMode: 'auto', offer: [att, employees] })), inds)).status, 303);
    const [a] = await activeRules(id);
    assert.deepEqual(await ownList(a.id), [att, employees].sort((x, y) => x - y));
    // The page draws its box (no JavaScript) and marks it kept, so the script shows it too.
    const shown = (await page(people.admin, `/admin/projects/${id}`).expect(200)).text;
    assert.match(shown, new RegExp(`data-metric-id="${employees}" data-ck-ind-kept><input type="checkbox" id="ckInd-1-${employees}" name="ckInd-1" value="${employees}" checked`));
    assert.doesNotMatch(shown, new RegExp(`data-metric-id="${att}"[^>]*data-ck-ind-kept`));
    // People served joins What workers report and is ticked on the row (every box was).
    // Every offered project indicator is ticked, but so is the kept one: a list, not "all".
    const more = { indicatorsSent: '1', ind: [String(att), String(served)] };
    const rows = (await savedRows(id)).map((r) => ({ ...r, inds: [att, employees, served], indMode: 'auto', offer: [att, served, employees] }));
    assert.equal((await saveViaPage(people.admin, id, rows, more)).status, 303);
    const [b] = await activeRules(id);
    assert.deepEqual(await ownList(b.id), [att, served, employees].sort((x, y) => x - y));
    // Unticking the kept one on the row: every offered box ticked and nothing else is "all".
    const all = (await savedRows(id)).map((r) => ({ ...r, inds: [att, served], indMode: 'auto', offer: [att, served, employees] }));
    assert.equal((await saveViaPage(people.admin, id, all, more)).status, 303);
    const [c] = await activeRules(id);
    assert.deepEqual(await ownList(c.id), []);
  });

  test('§164 d: without JavaScript, a project with no indicators adds one typed in + Add a new indicator; its check-in stays "all"', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.admin, [{ name: 'Monthly update', type: 'entry', every: 'month', startOn: start, inds: [], indMode: 'auto' }], { indicatorsSent: '1' });
    assert.deepEqual(await db('project_indicators').where({ project_id: id }).pluck('metric_definition_id'), []);
    // The page draws every indicator's box on the row, ticked (no project indicators to
    // narrow to), and offers them all.
    const shown = (await page(people.admin, `/admin/projects/${id}`).expect(200)).text;
    const boxes = [...shown.matchAll(/name="ckInd-1" value="(\d+)" checked/g)].map((m) => Number(m[1]));
    assert.ok(boxes.length > 1);
    const label = `No-JS first indicator ${Date.now()}`;
    const rows = (await savedRows(id)).map((r) => ({ ...r, inds: boxes, indMode: 'auto', offer: boxes }));
    const res = await saveViaPage(people.admin, id, rows, { indicatorsSent: '1', 'newIndLabel-1': label, 'newIndUnit-1': 'things' });
    assert.equal(res.status, 303, res.text?.match(/<div class="notice notice--error[\s\S]*?<\/div>/)?.[0]);
    assert.equal((await db('project_indicators').where({ project_id: id })).length, 1);
    const [r] = await activeRules(id);
    assert.deepEqual(await ownList(r.id), []);
  });
});
