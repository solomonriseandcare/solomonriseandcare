// Final polish R22 (LE C.1 #3 and #4, DECISIONS §100's open point), the admin part:
// removing a check-in (or changing its type) in the page's Save skips its late dates
// nobody sent, in the same transaction and with an Activity row, so they leave To do
// and the phone's Late list on the next bootstrap; and the admin's "What workers are
// asked now" says Late by the one rule (due-state.js: before today in the staff time
// zone), as the phone does. The bootstrap's own due words are the field lane's part.

// Why it matters: when an admin removes a check-in from a project, the dates already
// missed would otherwise stay on every field worker's Late list for ever, asking for
// visits nobody plans to make. They are skipped (kept for the record, with a reason),
// in the same transaction as the Save, and audited once as checkin.skip.
//
// Set-up: one database (plain seed); an admin (`editor`, named before R23) and a field
// worker, both from signedInCookie(). Projects are created and saved through the real
// project page form; ckFields() builds the check-in rows the page posts
// (ckId-1, ckName-1...). The field worker is on each project's team, so the tests can
// read what their phone would download (bootstrap).
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
const { signedInCookie } = await import('../helpers/auth.js');
const { projectCheckins, staffToday } = await import('../../src/services/checkins.js');

const people = {};
let refs;
let today;
let seq = 0;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const daysFrom = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const bootstrap = async (who) => (await request.get('/api/field/bootstrap').set('Cookie', who.cookie).set('X-SRCA-Client', 'field').expect(200)).body;

function basics(overrides = {}) {
  seq += 1;
  return {
    name: `Leftovers ${process.pid}-${seq}`,
    projectTypeId: String(refs.school.id),
    provinceId: String(refs.province.id),
    areaLabel: 'Auki area, Malaita',
    status: 'active',
    startDate: daysFrom(today, -70),
    progressMode: 'ongoing',
    teamSent: '1',
    team: [String(people.field.id)],
    ...overrides,
  };
}
// The check-in section of the project form, as the page posts it: a saved row carries
// its id, a new row ckAdd, and a removed row ckRemove.
function ckFields(rows) {
  const out = { checkinsSent: '1' };
  rows.forEach((r, i) => {
    const n = i + 1;
    if (r.id) out[`ckId-${n}`] = String(r.id);
    else out[`ckAdd-${n}`] = '1';
    out[`ckName-${n}`] = r.name ?? '';
    out[`ckType-${n}`] = r.type;
    out[`ckEvery-${n}`] = r.every;
    out[`ckStart-${n}`] = r.startOn;
    if (r.remove) out[`ckRemove-${n}`] = '1';
  });
  return out;
}
async function addViaPage(rows) {
  const res = await form(people.editor, '/admin/projects', { ...basics(), ...ckFields(rows) });
  assert.equal(res.status, 303);
  return Number(/\/admin\/projects\/(\d+)$/.exec(res.headers.location)[1]);
}
async function saveViaPage(projectId, rows) {
  const p = await db('projects').where({ id: projectId }).first();
  return form(people.editor, `/admin/projects/${projectId}`, { ...basics({ name: p.name, startDate: p.start_date }), expectedUpdatedAt: p.updated_at.toISOString(), ...ckFields(rows) });
}
// The check-in rows as the page shows them, ready to be changed and posted back.
const savedRows = async (projectId) => (await projectCheckins(projectId)).rows.map((r) => ({ id: r.id, name: r.name, type: r.type, every: r.every, startOn: r.startOn }));
// Late ones and the one due today: a removed check-in asks for neither.
const lateOf = (ruleId) => db('checkins').where({ rule_id: ruleId }).where('due_date', '<=', today).orderBy('due_date');

before(async () => {
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  people.editor = await session(['admin']);
  people.field = await session(['field']);
  today = await staffToday();
  refs = {
    school: await db('project_types').where({ name: 'School / education' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
});

// Removing a check-in, or changing its type, skips only the dates nobody sent. A date an
// entry already covers is never touched, and other check-ins keep their late dates.
describe('a removed check-in\'s late dates leave To do (R22)', () => {
  test('Remove skips its late check-ins nobody sent, with one Activity row; the next bootstrap has none of them', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage([
      { name: 'Monthly update', type: 'entry', every: 'month', startOn: start },
      { name: 'Weekly count', type: 'entry', every: 'week', startOn: start },
    ]);
    const [, weekly] = await db('project_checkin_rules').where({ project_id: id, is_active: true }).orderBy(['sort_order', 'id']).select('id');
    const late = await lateOf(weekly.id);
    assert.ok(late.length >= 5, 'the weekly one has late dates nobody sent');
    const before = await bootstrap(people.field);
    const mine = (b) => (b.projects.find((p) => p.id === id)?.checkins ?? []).filter((c) => c.ruleId === weekly.id);
    assert.ok(mine(before).length >= 1, 'the phone is asked for them');

    const rows = await savedRows(id);
    rows[1].remove = true;
    const res = await saveViaPage(id, rows);
    assert.equal(res.status, 303);

    const after = await lateOf(weekly.id);
    assert.equal(after.length, late.length, 'kept for the record');
    assert.ok(after.every((c) => c.skipped_at && c.skipped_reason === 'Removed from the project page'));
    const activity = await db('audit_log').where({ action: 'checkin.skip', entity_type: 'checkin_rule', entity_id: String(weekly.id) }).first();
    assert.ok(activity, 'an Activity row');
    assert.equal(activity.before.count, late.length);
    assert.deepEqual(activity.after.checkinIds.map(Number).sort((a, b) => a - b), late.map((c) => Number(c.id)).sort((a, b) => a - b));
    assert.equal(mine(await bootstrap(people.field)).length, 0, 'gone from the phone on the next bootstrap');
    const shown = (await page(people.editor, `/admin/projects/${id}`).expect(200)).text;
    assert.match(shown, /late check-ins nobody sent were skipped/);
    // The other check-in keeps its late dates.
    const [monthly] = await db('project_checkin_rules').where({ project_id: id, is_active: true }).select('id');
    assert.ok((await lateOf(monthly.id)).some((c) => !c.skipped_at));
  });

  test('changing a check-in\'s type skips its late dates too; a sent one is never touched', async () => {
    const start = daysFrom(today, -70);
    const id = await addViaPage([{ name: 'Monthly update', type: 'entry', every: 'month', startOn: start }]);
    const [rule] = await db('project_checkin_rules').where({ project_id: id, is_active: true }).select('id');
    const late = await lateOf(rule.id);
    assert.ok(late.length >= 2);
    // One late date was covered by an entry: it stays as it is.
    const reportId = crypto.randomUUID();
    await db('field_reports').insert({ id: reportId, project_id: id, entry_type: 'visit', submitted_by: people.field.id, device_created_at: new Date(), visit_date: late[0].due_date, gps_status: 'skipped', status: 'pending_review', client_app_version: 'test' });
    await db('field_report_checkins').insert({ report_id: reportId, checkin_id: late[0].id });
    const rows = await savedRows(id);
    rows[0].type = 'story';
    assert.equal((await saveViaPage(id, rows)).status, 303);
    const after = await db('checkins').whereIn('id', late.map((c) => c.id)).orderBy('due_date');
    assert.equal(after[0].skipped_at, null, 'the one an entry covers');
    assert.ok(after.slice(1).every((c) => c.skipped_at && c.skipped_reason === 'Its type changed on the project page'));
  });
});

// The admin and the phone use one rule (src/services/due-state.js): late means due before
// today in the staff time zone, even while v_checkins still calls it due (inside its
// window). See due-state.test.js for the rule on its own.
describe('one rule for "late" in the admin (R22, due-state.js)', () => {
  test('a check-in due yesterday reads Late, one due today Due now, a later one Next', async () => {
    const id = await addViaPage([]);
    const mk = async (name, day) => {
      const [r] = await db('project_checkin_rules').insert({ project_id: id, name, entry_type: 'visit', schedule: 'once', start_date: daysFrom(today, -70), first_due_offset_days: 70 + day }).returning('id');
      await db('checkins').insert({ rule_id: r.id, due_date: daysFrom(today, day) });
    };
    await mk('Yesterday', -1);
    await mk('Today', 0);
    await mk('Soon', 3);
    // Still inside its 7-day window, so v_checkins calls yesterday's "due"; the admin says Late, as the phone does.
    assert.equal((await db('v_checkins').where({ rule_name: 'Yesterday' }).whereIn('rule_id', db('project_checkin_rules').where({ project_id: id }).select('id')).first()).state, 'due');
    const { asked } = await projectCheckins(id);
    assert.deepEqual(asked.map((a) => [a.kind, a.name]), [['late', 'Yesterday'], ['due', 'Today'], ['next', 'Soon']]);
    const shown = (await page(people.editor, `/admin/projects/${id}`).expect(200)).text;
    assert.match(shown, /<strong>Late:<\/strong> Yesterday, due /);
    assert.match(shown, /<strong>Due now:<\/strong> Today, due /);
  });
});

// Rules from the old plan screens with entry type Photos still exist in production
// data; they read as an Entry that needs photos, on the page and on the phone.
describe('the old plans\' Photos check-ins are Entry check-ins with their photos (R21)', () => {
  test('a legacy Photos rule reads Entry with Photos needed; the bootstrap sends form "entry" and photosRequired', async () => {
    const id = await addViaPage([]);
    const [rule] = await db('project_checkin_rules')
      .insert({ project_id: id, name: 'Installation photos', entry_type: 'visit', schedule: 'monthly', photos_required: 2, start_date: daysFrom(today, -70), first_due_offset_days: 0 })
      .returning('id');
    await db('checkins').insert({ rule_id: rule.id, due_date: today });
    const { rows } = await projectCheckins(id);
    const row = rows.find((r) => r.id === rule.id);
    assert.deepEqual([row.type, row.photosNeeded, row.extras], ['entry', 2, null]);
    const shown = (await page(people.editor, `/admin/projects/${id}`).expect(200)).text;
    assert.doesNotMatch(shown, /<option value="photos"/);
    const body = await bootstrap(people.field);
    const c = body.projects.find((p) => p.id === id).checkins.find((x) => x.ruleId === rule.id);
    assert.equal(c.form, 'entry');
    assert.equal(c.photosRequired, 2);
  });
});
