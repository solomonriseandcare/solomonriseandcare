// The project page's check-ins: the day a one-time check-in is asked, and the rows the
// page refuses (the verification fixes to DECISIONS §100). A one-time check-in left on
// today is asked today, whatever the edit; one moved to a day already past is accepted
// only when its open check-in moves with it (or the Save, or a planned project's first
// switch to Active, really writes the plan's past days), on any project status, or
// when a move of the project's start carries it along; never onto a day its own
// check-in was skipped; a sent one keeps the day it was due when the project's start
// moves, and so does its check-in once the entry is rejected, while the page still
// saves; two identical check-ins are refused, but not old ones a start move carries
// along; and a one-time check-in whose day passed before workers were asked says so on
// its row, in words true for the project's status.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in an admin and a viewer with signedInCookie() (a session
// row written directly, MFA already passed) and makes an admin and a field worker
// account for the service-level calls. "today" is staffToday(), the organization's own
// date, so the tests agree with the server about which days are past. Most tests drive
// the real project page: they post the same form fields the page sends (basics() plus
// ckFields()), and asScript() copies what the page's browser script does to the rows
// when the project's start moves. dataEdit() goes through the Data screen's service
// instead, so both ways of editing a project are held to the same rules.
// Why it matters: a check-in is what tells field workers what to send and when. A day
// moved into the past must never silently ask workers for something they can no longer
// send on time, and a check-in that already has an entry must keep its history.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
const checkins = await import('../../src/services/checkins.js');
const { createProjectRule, projectCheckins, staffToday, skipCheckin, formatDay } = checkins;
const { updateProject } = await import('../../src/services/projects.js');
const { signedInCookie, createUser } = await import('../helpers/auth.js');

const people = {};
let refs;
let today;
const daysFrom = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const NEVER_ASKED = /Workers were never asked for this: its day had already passed\. Move it to today or a later day to ask them, or remove it\./;
const NEVER_ASKED_NOT_ACTIVE = /Workers were never asked for this: its day had already passed\. Move it to a later day to ask them once the project is Active, or remove it\./;

// A signed-in staff member plus their CSRF token, read from the session API, for the
// form posts below.
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
// The page's error notice, for assertion messages that show why a Save was refused.
const errorBox = (res) => res.text?.match(/<div class="notice notice--error[\s\S]*?<\/div>/)?.[0] ?? '';

let seq = 0;
// The project page's basic fields, valid by default: an active school project in
// Malaita that started 70 days ago, so check-ins both before and after today exist.
function basics(overrides = {}) {
  seq += 1;
  return {
    name: `Check-in days ${process.pid}-${seq}`,
    projectTypeId: String(refs.school.id),
    provinceId: String(refs.province.id),
    areaLabel: 'Auki area, Malaita',
    status: 'active',
    startDate: daysFrom(today, -70),
    progressMode: 'ongoing',
    ...overrides,
  };
}

/** The Check-ins rows as form fields, numbered from 1 (done: a sent one-time check-in). */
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
    if (r.remove) out[`ckRemove-${n}`] = '1';
    if (r.done) out[`ckDone-${n}`] = '1';
  });
  return out;
}

// Create a project through + New project with these check-in rows; returns its id.
async function addViaPage(who, rows, overrides = {}) {
  const res = await form(who, '/admin/projects', { ...basics(overrides), ...ckFields(rows) });
  assert.equal(res.status, 303, `created (got ${res.status}: ${errorBox(res)})`);
  return Number(/\/admin\/projects\/(\d+)$/.exec(res.headers.location)[1]);
}

/** Save the page with the saved project's basics and these rows. */
async function saveViaPage(who, projectId, rows, overrides = {}) {
  const p = await db('projects').where({ id: projectId }).first();
  const tag = (await db('project_tag_links').where({ project_id: projectId }).pluck('tag_id')).map(String);
  return form(who, `/admin/projects/${projectId}`, {
    ...basics({ name: p.name, status: p.status, startDate: p.start_date, endDate: p.end_date ?? '', ...overrides }),
    tag,
    expectedUpdatedAt: p.updated_at.toISOString(),
    ...ckFields(rows),
  });
}

/** The page's saved rows, as it posts them back (a sent one-time check-in as done; keep: data-ck-keep). */
async function savedRows(projectId) {
  return (await projectCheckins(projectId)).rows.map((r) => ({
    id: r.id,
    name: r.name,
    type: r.type,
    every: r.every,
    startOn: r.startOn,
    done: r.finished,
    keep: r.beforeStart,
  }));
}

/**
 * The rows as the page's script posts them after the project's start moved
 * (public/js/admin/project-page.js): a row on the old start, or now before the new one,
 * takes the new start; not a sent one (its day is a hidden field) nor one kept on its
 * own day (data-ck-keep).
 */
const asScript = (rows, oldStart, newStart) =>
  rows.map((r) => (r.done || r.keep || !(r.startOn === oldStart || r.startOn < newStart) ? r : { ...r, startOn: newStart }));

// Shortcuts for reading what a Save really wrote: the project's current (active) rules,
// one rule by name, and a rule's check-ins in date order with their skip state.
const activeRules = (projectId) => db('project_checkin_rules').where({ project_id: projectId, is_active: true }).orderBy(['sort_order', 'id']).select('*');
const ruleNamed = async (projectId, name) => (await activeRules(projectId)).find((r) => r.name === name);
const checkinsOf = (ruleId) => db('checkins').where({ rule_id: ruleId }).orderBy(['due_date', 'id']).select('id', 'due_date', 'skipped_at', 'skipped_reason');

/** The Data screen's project edit (services/projects.js updateProject). */
async function dataEdit(projectId, changes) {
  const p = await db('projects').where({ id: projectId }).first();
  const base = {
    name: p.name,
    projectTypeId: p.project_type_id,
    provinceId: p.province_id,
    areaLabel: p.area_label,
    status: p.status,
    startDate: p.start_date,
    endDate: p.end_date,
    isPublished: p.is_published,
    isExample: p.is_example,
  };
  return updateProject(projectId, { ...base, ...changes }, { user: people.adminUser });
}

/**
 * An entry field staff sent for a check-in, inserted directly. Approved unless a status
 * is given; an entry waiting for review covers its check-in too, and a rejected one
 * opens it again.
 */
async function sendEntry(projectId, checkinId, status = 'approved') {
  const reportId = randomUUID();
  await db('field_reports').insert({
    id: reportId,
    project_id: projectId,
    entry_type: 'visit',
    submitted_by: people.worker.id,
    device_created_at: new Date(),
    visit_date: today,
    gps_status: 'skipped',
    status,
    client_app_version: 'test',
  });
  await db('field_report_checkins').insert({ report_id: reportId, checkin_id: checkinId });
  return reportId;
}

before(async () => {
  // R23 (team lane): the Website editor no longer edits projects, so the one who edits
  // check-ins here is an admin (the name `editor` is kept for the test's wording).
  people.editor = await session(['admin']);
  people.viewer = await session(['viewer']);
  people.adminUser = await createUser({ roles: ['admin'] });
  people.worker = await createUser({ roles: ['field'] });
  today = await staffToday();
  refs = {
    school: await db('project_types').where({ name: 'School / education' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
});

// A one-time check-in whose day is today is asked today, however the row got there.
describe('a one-time check-in left on today is asked today', () => {
  test('a repeating check-in made one-time for today', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Weekly visit', type: 'entry', every: 'week', startOn: daysFrom(today, -70) }]);
    const [rule] = await activeRules(id);
    const res = await saveViaPage(people.editor, id, [{ id: rule.id, name: 'Final visit', type: 'entry', every: 'once', startOn: today }]);
    assert.equal(res.status, 303, errorBox(res));
    const after = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([after.name, after.schedule], ['Final visit', 'once']);
    assert.deepEqual((await checkinsOf(rule.id)).map((c) => c.due_date), [today], 'its check-in is due today');
    const { asked } = await projectCheckins(id);
    assert.ok(asked.some((a) => a.kind === 'due' && a.name === 'Final visit'), 'workers are asked for it now');
  });

  test('a one-time check-in with no check-in yet (more than 60 days ahead) moved to today', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Far milestone', type: 'photos', every: 'once', startOn: daysFrom(today, 90) }]);
    const [rule] = await activeRules(id);
    assert.deepEqual(await checkinsOf(rule.id), [], 'not written yet: past the 60 days');
    const rows = await savedRows(id);
    rows[0].startOn = today;
    const res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 303, errorBox(res));
    assert.deepEqual((await checkinsOf(rule.id)).map((c) => [c.due_date, c.skipped_at]), [[today, null]]);
  });

  test('a skipped one-time check-in moved to today is asked again today', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Handover', type: 'entry', every: 'once', startOn: daysFrom(today, 5) }]);
    const [rule] = await activeRules(id);
    const [c] = await checkinsOf(rule.id);
    await skipCheckin(c.id, 'School holiday', { user: people.adminUser });
    const rows = await savedRows(id);
    rows[0].startOn = today;
    const res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 303, errorBox(res));
    const open = (await checkinsOf(rule.id)).filter((x) => x.skipped_at == null);
    assert.deepEqual(open.map((x) => x.due_date), [today]);
  });

  test('the Data screen: a one-time check-in\'s day set to today', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Far report', type: 'entry', every: 'once', startOn: daysFrom(today, 80) }]);
    const [rule] = await activeRules(id);
    await checkins.updateProjectRule(rule.id, { firstDueOffsetDays: 70 }, { user: people.adminUser });
    assert.deepEqual((await checkinsOf(rule.id)).map((c) => c.due_date), [today]);
  });
});

// Moving a one-time check-in to a past day is the risky edit: workers would never be
// asked for it. The page accepts it only when the open check-in moves with it (so the
// history stays one row) and refuses it onto a day its own check-in was skipped.
describe('a one-time check-in moved to a day already past', () => {
  test('with no check-in yet (more than 60 days ahead): refused on its row, nothing changes', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Final report', type: 'entry', every: 'once', startOn: daysFrom(today, 90) }]);
    const [rule] = await activeRules(id);
    const rows = await savedRows(id);
    rows[0].startOn = daysFrom(today, -5);
    const res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckStart-1">Choose today \([^)]*\) or a later day/);
    const after = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.equal(after.first_due_offset_days, rule.first_due_offset_days, 'its day is unchanged');
  });

  test('whose check-in was skipped: refused, and the skip is kept', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Mid-term photos', type: 'photos', every: 'once', startOn: daysFrom(today, 5) }]);
    const [rule] = await activeRules(id);
    const [c] = await checkinsOf(rule.id);
    await skipCheckin(c.id, 'Road closed', { user: people.adminUser });
    const rows = await savedRows(id);
    rows[0].startOn = daysFrom(today, -2);
    const res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckStart-1">Choose today/);
    const kept = await checkinsOf(rule.id);
    assert.equal(kept.length, 1);
    assert.deepEqual([kept[0].id, kept[0].due_date, kept[0].skipped_reason], [c.id, daysFrom(today, 5), 'Road closed']);
  });

  test('with its open check-in: the check-in moves with it (the same one)', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Before photos', type: 'photos', every: 'once', startOn: daysFrom(today, 5) }]);
    const [rule] = await activeRules(id);
    const [c] = await checkinsOf(rule.id);
    const rows = await savedRows(id);
    rows[0].startOn = daysFrom(today, -3);
    const res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 303, errorBox(res));
    assert.deepEqual((await checkinsOf(rule.id)).map((x) => [x.id, x.due_date]), [[c.id, daysFrom(today, -3)]]);
  });

  test('one never asked keeps saving while its day stays; a new past day is refused, today is asked', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Monthly update', type: 'entry', every: 'month', startOn: daysFrom(today, -70) }]);
    // As the old plans left them (rehearsal: wash-stations, safe-homes): its day passed
    // before workers were asked, so it has no check-in at all.
    const { rule } = await createProjectRule(id, { name: 'Installation photos', entryType: 'visit', schedule: 'once', firstDueOffsetDays: 10, photosRequired: 2 }, { user: people.adminUser });
    assert.deepEqual(await checkinsOf(rule.id), []);
    const rows = await savedRows(id);
    rows[0].name = 'Monthly visit';
    let res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 303, `the page still saves: ${errorBox(res)}`);
    rows[0].name = 'Monthly update';
    rows[1].name = 'Install photos';
    res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 303, `renaming it keeps its day: ${errorBox(res)}`);
    rows[1].startOn = daysFrom(today, -50);
    res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckStart-2">Choose today/);
    rows[1].startOn = today;
    res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 303, errorBox(res));
    assert.deepEqual((await checkinsOf(rule.id)).map((c) => c.due_date), [today]);
  });
  test('carried to the new start when the project\'s start moves past its day, skipped or never asked: saved, the skip kept, nothing asked', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.editor, [
      { name: 'Monthly update', type: 'entry', every: 'month', startOn: start },
      { name: 'Opening photos', type: 'photos', every: 'once', startOn: daysFrom(today, -60) },
    ]);
    const opening = await ruleNamed(id, 'Opening photos');
    const [c] = await checkinsOf(opening.id);
    await skipCheckin(c.id, 'Not needed', { user: people.adminUser });
    // As the old plans left them (rehearsal: safe-homes "After photos", days after the
    // start): its day passed before workers were asked.
    const { rule: afterPhotos } = await createProjectRule(id, { name: 'After photos', entryType: 'visit', schedule: 'once', firstDueOffsetDays: 15, photosRequired: 1 }, { user: people.adminUser });
    assert.deepEqual(await checkinsOf(afterPhotos.id), []);
    // The page's script carries both to the new start; the editor touched neither.
    const newStart = daysFrom(today, -40);
    const res = await saveViaPage(people.editor, id, asScript(await savedRows(id), start, newStart), { startDate: newStart });
    assert.equal(res.status, 303, errorBox(res));
    assert.deepEqual((await savedRows(id)).map((r) => r.startOn), [newStart, newStart, newStart]);
    const kept = await checkinsOf(opening.id);
    assert.deepEqual(kept.map((x) => [x.id, x.due_date, x.skipped_reason]), [[c.id, daysFrom(today, -60), 'Not needed']], 'the skip is kept');
    assert.deepEqual(await checkinsOf(afterPhotos.id), [], 'nothing is asked');
    assert.deepEqual((await projectCheckins(id)).rows.map((r) => r.neverAsked), [false, false, true], 'and the never-asked one still says so');
  });

  test('moved back onto the day its own check-in was skipped (past, or today): refused, its open check-in kept', async () => {
    const id = await addViaPage(people.editor, [
      { name: 'Milestone', type: 'entry', every: 'once', startOn: daysFrom(today, -10) },
      { name: 'Today one', type: 'entry', every: 'once', startOn: today },
    ]);
    for (const [name, day] of [
      ['Milestone', daysFrom(today, -10)],
      ['Today one', today],
    ]) {
      const rule = await ruleNamed(id, name);
      const [skipped] = await checkinsOf(rule.id);
      assert.equal(skipped.due_date, day);
      await skipCheckin(skipped.id, 'Not then', { user: people.adminUser });
      let rows = await savedRows(id);
      const n = rows.findIndex((r) => r.id === rule.id);
      rows[n].startOn = daysFrom(today, 10);
      let res = await saveViaPage(people.editor, id, rows);
      assert.equal(res.status, 303, errorBox(res));
      const asked = await checkinsOf(rule.id);
      assert.deepEqual(asked.map((x) => [x.due_date, x.skipped_at == null]), [[day, false], [daysFrom(today, 10), true]], 'asked again on its new day');
      rows = await savedRows(id);
      rows[n].startOn = day;
      res = await saveViaPage(people.editor, id, rows);
      assert.equal(res.status, 422, name);
      assert.ok(
        res.text.includes(`href="#ckStart-${n + 1}">Its check-in on ${formatDay(day)} was skipped, so workers can’t be asked for it on that day again. Choose another day.`),
        `${name}: ${errorBox(res)}`,
      );
      assert.deepEqual(await checkinsOf(rule.id), asked, 'nothing changed');
    }
  });
});

// The same rule for a brand-new one-time check-in, per project status: past days are
// written only when the Save (or a planned project's first switch to Active) really
// writes them, otherwise the row is refused.
describe('a new one-time check-in on a day already past, whatever the project\'s status', () => {
  test('a paused project: refused (resuming would never ask it)', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Weekly visit', type: 'entry', every: 'week', startOn: daysFrom(today, -70) }]);
    await dataEdit(id, { status: 'paused' });
    const rows = await savedRows(id);
    const res = await saveViaPage(people.editor, id, [...rows, { name: 'Handover photos', type: 'photos', every: 'once', startOn: daysFrom(today, -3) }]);
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckStart-2">Choose today/);
    assert.equal((await activeRules(id)).length, 1, 'nothing was added');
    // A later day is fine.
    const ok = await saveViaPage(people.editor, id, [...rows, { name: 'Handover photos', type: 'photos', every: 'once', startOn: daysFrom(today, 3) }]);
    assert.equal(ok.status, 303, errorBox(ok));
  });

  test('a planned project that was active before, switched back to active: refused (its past is not written again)', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Weekly visit', type: 'entry', every: 'week', startOn: daysFrom(today, -70) }]);
    let res = await saveViaPage(people.editor, id, await savedRows(id), { status: 'planned' });
    assert.equal(res.status, 303, errorBox(res));
    const rows = await savedRows(id);
    res = await saveViaPage(people.editor, id, [...rows, { name: 'Opening day', type: 'entry', every: 'once', startOn: daysFrom(today, -3) }], { status: 'active' });
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckStart-2">Choose today/);
    assert.equal((await db('projects').where({ id }).first()).status, 'planned', 'nothing was saved');
  });

  test('a planned project that stays planned: accepted while its first switch to Active writes past days, and asked then', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Monthly update', type: 'entry', every: 'month', startOn: daysFrom(today, -70) }], { status: 'planned' });
    const rows = await savedRows(id);
    const res = await saveViaPage(people.editor, id, [...rows, { name: 'Opening day', type: 'entry', every: 'once', startOn: daysFrom(today, -3) }]);
    assert.equal(res.status, 303, errorBox(res));
    const rule = await ruleNamed(id, 'Opening day');
    assert.deepEqual(await checkinsOf(rule.id), [], 'not asked while planned');
    assert.deepEqual((await projectCheckins(id)).rows.map((r) => r.neverAsked), [false, false], 'and its row has no never-asked note');
    await dataEdit(id, { status: 'active' });
    assert.deepEqual((await checkinsOf(rule.id)).map((c) => c.due_date), [daysFrom(today, -3)], 'asked when it becomes Active');
  });

  test('a planned project with check-ins before today already, staying planned: refused (they are not written again)', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Weekly visit', type: 'entry', every: 'week', startOn: daysFrom(today, -70) }]);
    let res = await saveViaPage(people.editor, id, await savedRows(id), { status: 'planned' });
    assert.equal(res.status, 303, errorBox(res));
    res = await saveViaPage(people.editor, id, [...(await savedRows(id)), { name: 'Opening day', type: 'entry', every: 'once', startOn: daysFrom(today, -3) }]);
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckStart-2">Choose today/);
  });

  test('a planned project with no check-ins yet, switched to active: accepted and written (its past days are written)', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Monthly update', type: 'entry', every: 'month', startOn: daysFrom(today, -70) }], { status: 'planned' });
    const rows = await savedRows(id);
    const res = await saveViaPage(people.editor, id, [...rows, { name: 'Opening day', type: 'entry', every: 'once', startOn: daysFrom(today, -3) }], { status: 'active' });
    assert.equal(res.status, 303, errorBox(res));
    const rule = await ruleNamed(id, 'Opening day');
    assert.deepEqual((await checkinsOf(rule.id)).map((c) => c.due_date), [daysFrom(today, -3)]);
  });

  test('switched to active, when another row of the same Save moves an open check-in before today: refused (no past days are written then)', async () => {
    const id = await addViaPage(
      people.editor,
      [
        { name: 'Opening', type: 'entry', every: 'once', startOn: daysFrom(today, -60) },
        { name: 'Launch', type: 'entry', every: 'once', startOn: today },
      ],
      { status: 'planned' },
    );
    // As if it was active this morning: Launch's check-in, due today, is still open.
    const launch = await ruleNamed(id, 'Launch');
    await db('checkins').insert({ rule_id: launch.id, due_date: today });
    const rows = await savedRows(id);
    rows[0].startOn = daysFrom(today, -50);
    rows[1].startOn = daysFrom(today, -10);
    const res = await saveViaPage(people.editor, id, rows, { status: 'active' });
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckStart-1">Choose today/);
    assert.equal((await db('projects').where({ id }).first()).status, 'planned');
  });

  test('a new project: accepted and written', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Opening day', type: 'entry', every: 'once', startOn: daysFrom(today, -60) }]);
    const rule = await ruleNamed(id, 'Opening day');
    assert.deepEqual((await checkinsOf(rule.id)).map((c) => c.due_date), [daysFrom(today, -60)]);
  });
});

// A one-time check-in that already has an entry keeps its due day when the project's
// start moves, so the record of what was sent and when stays true, even after the entry
// is rejected and the check-in opens again.
describe('a sent one-time check-in when the project\'s start moves', () => {
  test('its row keeps the day it was due, and a rejected entry later leaves its check-in there', async () => {
    const start = daysFrom(today, -70);
    const day = daysFrom(today, -60);
    const id = await addViaPage(people.editor, [
      { name: 'Monthly update', type: 'entry', every: 'month', startOn: start },
      { name: 'Opening', type: 'entry', every: 'once', startOn: day },
    ]);
    const rule = await ruleNamed(id, 'Opening');
    const [c] = await checkinsOf(rule.id);
    assert.equal(c.due_date, day);
    const reportId = await sendEntry(id, c.id);
    const label = `Entry, once on ${formatDay(day)}`;

    // The start moves earlier (the page sends the sent one as done, name only).
    let rows = await savedRows(id);
    assert.equal(rows[1].done, true);
    let res = await saveViaPage(people.editor, id, rows, { startDate: daysFrom(today, -80) });
    assert.equal(res.status, 303, errorBox(res));
    rows = await savedRows(id);
    assert.equal(rows[1].startOn, day, 'the row still says the day it was due');
    let shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.ok(shown.text.includes(label), 'and the page draws it');

    // The start moves past that day.
    rows[0].startOn = daysFrom(today, -50);
    res = await saveViaPage(people.editor, id, rows, { startDate: daysFrom(today, -50) });
    assert.equal(res.status, 303, errorBox(res));
    assert.equal((await savedRows(id))[1].startOn, day);
    shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.ok(shown.text.includes(label));

    // The Data screen moves it again.
    await dataEdit(id, { startDate: daysFrom(today, -45) });
    assert.equal((await savedRows(id))[1].startOn, day);

    // The entry is rejected: the check-in is open again, and a re-date leaves it on its day.
    await db('field_reports').where({ id: reportId }).update({ status: 'rejected' });
    await dataEdit(id, { endDate: daysFrom(today, 200) });
    assert.deepEqual((await checkinsOf(rule.id)).map((x) => [x.id, x.due_date]), [[c.id, day]]);
    assert.equal((await savedRows(id))[1].startOn, day);
    // And so does a later move of the start, however small (before, its day jumped by
    // the stale offset).
    await dataEdit(id, { startDate: daysFrom(today, -44) });
    assert.deepEqual((await checkinsOf(rule.id)).map((x) => [x.id, x.due_date]), [[c.id, day]]);
    assert.equal((await savedRows(id))[1].startOn, day);
  });

  test('moved on the Data screen, its day stays too', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Opening', type: 'entry', every: 'once', startOn: daysFrom(today, -60) }]);
    const rule = await ruleNamed(id, 'Opening');
    const [c] = await checkinsOf(rule.id);
    await sendEntry(id, c.id, 'pending_review');
    await dataEdit(id, { startDate: daysFrom(today, -65) });
    assert.equal((await savedRows(id))[0].startOn, daysFrom(today, -60));
    const after = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.equal(after.start_date, daysFrom(today, -65), 'it still counts from the project\'s start');
    assert.equal(after.first_due_offset_days, 5);
  });

  test('once its entry is rejected, the page still saves its row as drawn, and later start moves leave its check-in on its day', async () => {
    const start = daysFrom(today, -70);
    const day = daysFrom(today, -60);
    const id = await addViaPage(people.editor, [
      { name: 'Monthly update', type: 'entry', every: 'month', startOn: start },
      { name: 'Opening', type: 'entry', every: 'once', startOn: day },
    ]);
    const rule = await ruleNamed(id, 'Opening');
    const [c] = await checkinsOf(rule.id);
    const reportId = await sendEntry(id, c.id, 'pending_review');
    let res = await saveViaPage(people.editor, id, asScript(await savedRows(id), start, daysFrom(today, -50)), { startDate: daysFrom(today, -50) });
    assert.equal(res.status, 303, errorBox(res));
    await db('field_reports').where({ id: reportId }).update({ status: 'rejected' });

    // Its check-in is open again on its day, before the project's start. The page saves
    // with its rows as drawn (only the project renamed, then the row).
    const rows = await savedRows(id);
    assert.deepEqual([rows[1].startOn, rows[1].done], [day, false]);
    res = await saveViaPage(people.editor, id, rows, { name: `Renamed ${id}` });
    assert.equal(res.status, 303, errorBox(res));
    res = await saveViaPage(people.editor, id, [rows[0], { ...rows[1], name: 'Opening day' }]);
    assert.equal(res.status, 303, errorBox(res));
    // Its row can be edited, and the page's script leaves its day where it is (data-ck-keep).
    assert.deepEqual((await savedRows(id)).map((r) => r.keep), [false, true]);
    const shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.match(shown.text, new RegExp(`id="ckStart-2" name="ckStart-2" type="date" value="${day}" data-ck-start data-ck-keep>`));
    assert.match(shown.text, /id="ckStart-1" name="ckStart-1" type="date" value="[^"]*" data-ck-start>/);
    // Another day before the start is still refused.
    res = await saveViaPage(people.editor, id, [rows[0], { ...rows[1], name: 'Opening day', startOn: daysFrom(day, 1) }]);
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckStart-2">Choose a day on or after the project&#39;s start/);

    // The start moves again, on the page as its script posts the rows, then on the Data
    // screen: the check-in stays on its day (the same one), and so does its row.
    res = await saveViaPage(people.editor, id, asScript(await savedRows(id), daysFrom(today, -50), daysFrom(today, -49)), { startDate: daysFrom(today, -49) });
    assert.equal(res.status, 303, errorBox(res));
    await dataEdit(id, { startDate: daysFrom(today, -48) });
    assert.deepEqual((await checkinsOf(rule.id)).map((x) => [x.id, x.due_date]), [[c.id, day]]);
    assert.equal((await savedRows(id))[1].startOn, day);

    // The start back on or before its day: it counts from the project's start again.
    await dataEdit(id, { startDate: daysFrom(today, -65) });
    const back = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([back.start_date, back.first_due_offset_days], [daysFrom(today, -65), 5]);
    assert.deepEqual((await checkinsOf(rule.id)).map((x) => [x.id, x.due_date]), [[c.id, day]]);
    assert.equal((await savedRows(id))[1].keep, false);
  });

  test('once its entry is rejected, moved to today: its check-in moves there and counts from the project\'s start again', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Opening', type: 'entry', every: 'once', startOn: daysFrom(today, -60) }]);
    const rule = await ruleNamed(id, 'Opening');
    const [c] = await checkinsOf(rule.id);
    const reportId = await sendEntry(id, c.id);
    await dataEdit(id, { startDate: daysFrom(today, -40) });
    await db('field_reports').where({ id: reportId }).update({ status: 'rejected' });
    const rows = await savedRows(id);
    rows[0].startOn = today;
    const res = await saveViaPage(people.editor, id, rows);
    assert.equal(res.status, 303, errorBox(res));
    assert.deepEqual((await checkinsOf(rule.id)).map((x) => [x.id, x.due_date]), [[c.id, today]]);
    const after = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([after.start_date, after.first_due_offset_days], [daysFrom(today, -40), 40]);
  });

  /** A project whose sent "Opening" kept its day before the moved start, its entry since rejected. */
  async function keptOpening() {
    const id = await addViaPage(people.editor, [
      { name: 'Monthly update', type: 'entry', every: 'month', startOn: daysFrom(today, -70) },
      { name: 'Opening', type: 'entry', every: 'once', startOn: daysFrom(today, -60) },
    ]);
    const rule = await ruleNamed(id, 'Opening');
    const [c] = await checkinsOf(rule.id);
    const reportId = await sendEntry(id, c.id);
    await dataEdit(id, { startDate: daysFrom(today, -50) });
    await db('field_reports').where({ id: reportId }).update({ status: 'rejected' });
    const kept = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([kept.start_date, kept.first_due_offset_days], [daysFrom(today, -70), 10], 'it keeps its own start');
    assert.equal((await savedRows(id))[1].keep, true);
    return { id, rule };
  }
  const upcomingOf = async (ruleId) => (await checkinsOf(ruleId)).filter((x) => x.due_date > today).map((x) => x.due_date);
  const weeklyFrom = (first) => {
    const out = [];
    for (let d = first; d <= daysFrom(today, checkins.GENERATE_DAYS_AHEAD); d = daysFrom(d, 7)) out.push(d);
    return out;
  };

  test('once its entry is rejected, made to repeat on the page: it counts from the project\'s start again on the day chosen, and later Saves and the nightly run leave it there', async () => {
    const { id, rule } = await keptOpening();
    const rows = await savedRows(id);
    const first = daysFrom(today, 1);
    let res = await saveViaPage(people.editor, id, [rows[0], { ...rows[1], every: 'week', startOn: first }]);
    assert.equal(res.status, 303, errorBox(res));
    const after = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([after.schedule, after.start_date, after.first_due_offset_days], ['weekly', daysFrom(today, -50), 51]);
    assert.deepEqual((await savedRows(id))[1], { ...rows[1], every: 'week', startOn: first, keep: false });
    assert.deepEqual(await upcomingOf(rule.id), weeklyFrom(first));

    // The page saved again as drawn changes nothing (before, the day jumped by the old
    // start's distance and a second weekly series was written beside the first).
    res = await saveViaPage(people.editor, id, await savedRows(id));
    assert.equal(res.status, 303, errorBox(res));
    const again = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([again.start_date, again.first_due_offset_days, again.updated_at.getTime()], [after.start_date, 51, after.updated_at.getTime()]);
    await checkins.generateAllCheckins();
    assert.deepEqual(await upcomingOf(rule.id), weeklyFrom(first));
    assert.equal((await savedRows(id))[1].startOn, first);
  });

  test('once its entry is rejected, changed on the Data screen: its day stays as typed, and a repeating day before the start is refused', async () => {
    const { id, rule } = await keptOpening();
    // "First due, days after the start" counts from its own "Counts from" (70 days ago).
    await assert.rejects(checkins.updateProjectRule(rule.id, { schedule: 'weekly', firstDueOffsetDays: 15 }, { user: people.adminUser }), (err) => {
      assert.equal(err.status, 422);
      assert.equal(err.details?.field, 'firstDueOffsetDays');
      assert.match(err.message, new RegExp(`^A check-in that repeats must start on or after the project’s start, ${formatDay(daysFrom(today, -50))}\\.`));
      return true;
    });
    let now = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([now.schedule, now.start_date, now.first_due_offset_days], ['once', daysFrom(today, -70), 10]);

    // Moved after the start, still one-time: on the project's start again at once.
    await checkins.updateProjectRule(rule.id, { firstDueOffsetDays: 75 }, { user: people.adminUser });
    now = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([now.start_date, now.first_due_offset_days], [daysFrom(today, -50), 55]);
    assert.deepEqual(await upcomingOf(rule.id), [daysFrom(today, 5)]);

    // Kept on its day again, then made weekly there.
    const { id: id2, rule: rule2 } = await keptOpening();
    const first = daysFrom(today, 1);
    await checkins.updateProjectRule(rule2.id, { schedule: 'weekly', firstDueOffsetDays: 71 }, { user: people.adminUser });
    now = await db('project_checkin_rules').where({ id: rule2.id }).first();
    assert.deepEqual([now.schedule, now.start_date, now.first_due_offset_days], ['weekly', daysFrom(today, -50), 51]);
    assert.equal((await savedRows(id2))[1].startOn, first);
    assert.deepEqual(await upcomingOf(rule2.id), weeklyFrom(first));
    // The page saved as drawn: nothing to change, nothing moves.
    const res = await saveViaPage(people.editor, id2, await savedRows(id2));
    assert.equal(res.status, 303, errorBox(res));
    const shown = await page(people.editor, res.headers.location).expect(200);
    assert.match(shown.text, /No changes: everything was already saved\./);
    const again = await db('project_checkin_rules').where({ id: rule2.id }).first();
    assert.deepEqual([again.start_date, again.first_due_offset_days], [daysFrom(today, -50), 51]);
    await checkins.generateAllCheckins();
    assert.deepEqual(await upcomingOf(rule2.id), weeklyFrom(first));
  });

  test('a sent one-time check-in more than ten years after a start moved that far back can still be renamed, on the page and the Data screen', async () => {
    const id = await addViaPage(people.editor, [
      { name: 'Monthly update', type: 'entry', every: 'month', startOn: daysFrom(today, -70) },
      { name: 'Opening', type: 'entry', every: 'once', startOn: daysFrom(today, -60) },
    ]);
    const rule = await ruleNamed(id, 'Opening');
    const [c] = await checkinsOf(rule.id);
    await sendEntry(id, c.id);
    // A one-digit year typo: the start moves 3,700 days before the sent day.
    await dataEdit(id, { startDate: daysFrom(today, -3760) });
    const kept = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([kept.start_date, kept.first_due_offset_days], [daysFrom(today, -70), 10], 'past the ten-year offset limit: it keeps its own start');

    const rows = await savedRows(id);
    const res = await saveViaPage(people.editor, id, rows.map((r) => (r.name === 'Opening' ? { ...r, name: 'Opening day' } : r)));
    assert.equal(res.status, 303, errorBox(res));
    await checkins.updateProjectRule(rule.id, { name: 'Opening visit' }, { user: people.adminUser });
    const after = await db('project_checkin_rules').where({ id: rule.id }).first();
    assert.deepEqual([after.name, after.start_date, after.first_due_offset_days], ['Opening visit', daysFrom(today, -70), 10]);
    assert.deepEqual((await checkinsOf(rule.id)).map((x) => [x.id, x.due_date]), [[c.id, daysFrom(today, -60)]]);
  });

  test('the Data screen says which check-ins keep their own "Counts from"', async () => {
    const { TABLES_BY_NAME } = await import('../../src/admin/tables.js');
    const col = TABLES_BY_NAME.get('project_checkin_rules').columns.find((x) => x.name === 'start_date');
    assert.match(col.help, /^The project’s start date\. An earlier version keeps the one it had, and so does a one-time check-in due before the project’s start/);
  });
});

// Two identical check-ins (same name in any case, type, schedule and day) would ask
// workers twice for the same thing. New duplicates are refused; ones saved before this
// rule existed never block the page.
describe('two identical check-ins', () => {
  test('a new row the same as a saved one (name in any case, type, how often and day): refused on its row', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.editor, [{ name: 'Monthly update', type: 'entry', every: 'month', startOn: start }]);
    const rows = await savedRows(id);
    const res = await saveViaPage(people.editor, id, [...rows, { name: '  monthly UPDATE ', type: 'entry', every: 'month', startOn: start }]);
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckName-2">Another check-in is already called “monthly UPDATE”, with the same type, how often and day\./);
    assert.equal((await activeRules(id)).length, 1, 'nothing was added');
    // The friendly name a new row starts with counts too.
    const blank = await saveViaPage(people.editor, id, [...rows, { name: '', type: 'entry', every: 'month', startOn: start }]);
    assert.equal(blank.status, 422);
    assert.match(blank.text, /href="#ckName-2">Another check-in is already called “Monthly update”/);
  });

  test('two new rows the same: the second is refused', async () => {
    const id = await addViaPage(people.editor, []);
    const row = { name: 'Quarterly photos', type: 'photos', every: 'three_months', startOn: today };
    const res = await saveViaPage(people.editor, id, [row, { ...row }]);
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckName-2">Another check-in is already called “Quarterly photos”/);
    assert.equal((await activeRules(id)).length, 0);
  });

  test('a saved row edited into another: refused; a different day, type or how often is fine', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.editor, [
      { name: 'Monthly update', type: 'entry', every: 'month', startOn: start },
      { name: 'Monthly visit', type: 'entry', every: 'month', startOn: start },
    ]);
    const rows = await savedRows(id);
    const res = await saveViaPage(people.editor, id, [rows[0], { ...rows[1], name: 'Monthly Update' }]);
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckName-2">Another check-in is already called “Monthly Update”/);
    assert.equal((await ruleNamed(id, 'Monthly visit')).name, 'Monthly visit');
    // Field app 2.2.0 (R21): no Photos type; a Story is the other type.
    for (const change of [{ startOn: daysFrom(start, 1) }, { type: 'story' }, { every: 'week' }]) {
      const ok = await saveViaPage(people.editor, id, [rows[0], { ...rows[1], name: 'Monthly update', ...change }]);
      assert.equal(ok.status, 303, `${JSON.stringify(change)}: ${errorBox(ok)}`);
      const back = await saveViaPage(people.editor, id, rows);
      assert.equal(back.status, 303, errorBox(back));
    }
  });

  test('identical check-ins saved before (an old plan) do not block the page', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.editor, [{ name: 'Monthly update', type: 'entry', every: 'month', startOn: start }]);
    await createProjectRule(id, { name: 'Monthly update', entryType: 'visit', schedule: 'monthly' }, { user: people.adminUser });
    const rows = await savedRows(id);
    const res = await saveViaPage(people.editor, id, rows, { name: 'Renamed project' });
    assert.equal(res.status, 303, errorBox(res));
    // Moving the project's start moves both the same way: still fine.
    const moved = await saveViaPage(people.editor, id, rows, { startDate: daysFrom(today, -75) });
    assert.equal(moved.status, 303, errorBox(moved));
  });

  test('identical check-ins saved before, carried to a new start by the page\'s script: fine', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.editor, [{ name: 'Monthly update', type: 'entry', every: 'month', startOn: start }]);
    await createProjectRule(id, { name: 'Monthly update', entryType: 'visit', schedule: 'monthly' }, { user: people.adminUser });
    for (const newStart of [daysFrom(today, -75), daysFrom(today, -60)]) {
      const p = await db('projects').where({ id }).first();
      const res = await saveViaPage(people.editor, id, asScript(await savedRows(id), p.start_date, newStart), { startDate: newStart });
      assert.equal(res.status, 303, `${newStart}: ${errorBox(res)}`);
      assert.deepEqual((await savedRows(id)).map((r) => r.startOn), [newStart, newStart]);
    }
    // A new one like them is still refused.
    const res = await saveViaPage(people.editor, id, [...(await savedRows(id)), { name: 'Monthly update', type: 'entry', every: 'month', startOn: daysFrom(today, -60) }]);
    assert.equal(res.status, 422);
    assert.match(res.text, /href="#ckName-3">Another check-in is already called “Monthly update”/);
  });

  test('removing one of two, or a removed one the same as a new one, is fine', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage(people.editor, [{ name: 'Monthly update', type: 'entry', every: 'month', startOn: start }]);
    const rows = await savedRows(id);
    const res = await saveViaPage(people.editor, id, [{ ...rows[0], remove: true }, { name: 'Monthly update', type: 'entry', every: 'month', startOn: start }]);
    assert.equal(res.status, 303, errorBox(res));
    assert.equal((await activeRules(id)).length, 1);
  });
});

// A one-time check-in whose day passed before workers were ever asked has no check-in
// row at all. Its row on the page says so, with advice that fits the project's status,
// so staff are not misled into thinking it was asked.
describe('a one-time check-in never asked', () => {
  test('its row says so, and how to ask it; the date field points to the note', async () => {
    const id = await addViaPage(people.editor, [
      { name: 'Monthly update', type: 'entry', every: 'month', startOn: daysFrom(today, -70) },
      { name: 'Before photos', type: 'photos', every: 'once', startOn: daysFrom(today, -65) },
    ]);
    await createProjectRule(id, { name: 'Installation photos', entryType: 'visit', schedule: 'once', firstDueOffsetDays: 10, photosRequired: 2 }, { user: people.adminUser });
    const { rows } = await projectCheckins(id);
    assert.deepEqual(rows.map((r) => [r.name, r.neverAsked]), [
      ['Monthly update', false],
      ['Before photos', false],
      ['Installation photos', true],
    ]);
    const shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    const row3 = shown.text.match(/<li class="proj-ck"[^>]*data-n="3"[\s\S]*?<\/li>/)[0];
    assert.match(row3, NEVER_ASKED);
    assert.match(row3, /<p class="field__help proj-ck__note" id="ckNote-3">/);
    assert.match(row3, /id="ckStart-3" name="ckStart-3" type="date" value="[^"]*" data-ck-start aria-describedby="ckNote-3"/);
    // R21: what it asks for is its Photos needed field (2.2.0 has no Photos type).
    assert.match(row3, /id="ckPhotos-3" name="ckPhotos-3" type="number"[^>]*value="2"/, 'with what it asks for');
    const row2 = shown.text.match(/<li class="proj-ck"[^>]*data-n="2"[\s\S]*?<\/li>/)[0];
    assert.doesNotMatch(row2, NEVER_ASKED, 'one with its check-in (late) has no note');
    // A viewer reads why, without the advice to move it.
    const read = await page(people.viewer, `/admin/projects/${id}`).expect(200);
    // (2.2.0: no "Asks for 2 photos." words; the photos are the row's Photos needed.)
    assert.match(read.text, /Workers were never asked for this: its day had already passed\.<\/p>/);
    // Moved to today, it is asked and the note goes.
    const saved = await savedRows(id);
    saved[2].startOn = today;
    assert.equal((await saveViaPage(people.editor, id, saved)).status, 303);
    const after = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.doesNotMatch(after.text, NEVER_ASKED);
  });

  test('a sent one, a coming one and a planned project\'s (written when it starts) have no note', async () => {
    const id = await addViaPage(people.editor, [
      { name: 'Opening', type: 'entry', every: 'once', startOn: daysFrom(today, -60) },
      { name: 'Closing', type: 'entry', every: 'once', startOn: daysFrom(today, 90) },
    ]);
    const [c] = await checkinsOf((await ruleNamed(id, 'Opening')).id);
    await sendEntry(id, c.id);
    assert.deepEqual((await projectCheckins(id)).rows.map((r) => r.neverAsked), [false, false]);
    const planned = await addViaPage(people.editor, [{ name: 'Opening', type: 'entry', every: 'once', startOn: daysFrom(today, -60) }], { status: 'planned' });
    assert.deepEqual((await projectCheckins(planned)).rows.map((r) => r.neverAsked), [false]);
    const shown = await page(people.editor, `/admin/projects/${planned}`).expect(200);
    assert.doesNotMatch(shown.text, NEVER_ASKED);
  });

  test('a paused project\'s one whose day passed while paused says so', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Weekly visit', type: 'entry', every: 'week', startOn: daysFrom(today, -70) }]);
    await createProjectRule(id, { name: 'Handover', entryType: 'visit', schedule: 'once', firstDueOffsetDays: 5 }, { user: people.adminUser });
    await dataEdit(id, { status: 'paused' });
    assert.deepEqual((await projectCheckins(id)).rows.map((r) => r.neverAsked), [false, true]);
  });

  test('on a project that is not Active its note says a later day (today is not asked); a refused Save that moved the row drops it', async () => {
    const id = await addViaPage(people.editor, [{ name: 'Weekly visit', type: 'entry', every: 'week', startOn: daysFrom(today, -70) }]);
    await createProjectRule(id, { name: 'Handover', entryType: 'visit', schedule: 'once', firstDueOffsetDays: 5 }, { user: people.adminUser });
    await dataEdit(id, { status: 'paused' });
    const shown = await page(people.editor, `/admin/projects/${id}`).expect(200);
    assert.match(shown.text, NEVER_ASKED_NOT_ACTIVE);
    assert.doesNotMatch(shown.text, NEVER_ASKED);
    // A Save refused for something else draws the rows as posted: moved to a later day,
    // or made repeating, the row is no longer the one never asked.
    const rows = await savedRows(id);
    const tooLong = { ...rows[0], name: 'x'.repeat(81) };
    for (const change of [{ startOn: daysFrom(today, 5) }, { every: 'month' }]) {
      const res = await saveViaPage(people.editor, id, [tooLong, { ...rows[1], ...change }]);
      assert.equal(res.status, 422);
      assert.doesNotMatch(res.text, /Workers were never asked for this/, JSON.stringify(change));
    }
    const res = await saveViaPage(people.editor, id, [tooLong, rows[1]]);
    assert.equal(res.status, 422);
    assert.match(res.text, NEVER_ASKED_NOT_ACTIVE, 'left as it was, it keeps its note');
  });
});
