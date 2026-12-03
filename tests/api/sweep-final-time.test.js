// Regression tests for the final sweep's dates-and-time-zones fixes (hunt "time",
// 2026-12-03). Each test pins one bug so it cannot come back:
//   1. Field app To do: a post already sent (its photos still queued) that the last
//      download reflected no longer hides a different, still-owed check-in
//      (public/field/todo.js localCoverage).
//   2. The quarterly report's story window follows the staff time zone setting, the
//      zone srca_today() reads, not only STAFF_TZ (services/public-safe.js storyWindow).
//   3. A staff correction of an entry cannot move its visit date past today on the
//      staff clock (services/reports.js staffEdit, views/admin/entries/edit.ejs).
//   4. The staff invite email and the Team list say until what time (and in which zone)
//      the link works, not only the day: it expires to the second, 7 days after it was
//      made (routes/admin/team.js formatter().until; Activity's record of the invite,
//      views/admin/activity/_detail.ejs).
//   5. Field Settings' "Last sent" gives the day when the last good run was not today
//      (public/field/ui.js formatLastSent, used by screens-menu.js).
//
// Pure field modules are imported straight into Node, as tests/api/field-client.test.js
// does; they touch no DOM. The rest runs on this file's own database (createTestApp),
// with STAFF_TZ set to SRCA's own zone (Honiara), as on production.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { localCoverage, todoItems } from '../../public/field/todo.js';
import * as fieldUi from '../../public/field/ui.js';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp({ env: { STAFF_TZ: 'Pacific/Guadalcanal' } });
const { default: config } = await import('../../src/config.js');
const { setSetting } = await import('../../src/services/settings.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const email = await import('../../src/services/email.js');

const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
let seq = 0;

/** A staff session with its CSRF token, as a browser would hold it. */
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

/** One entry through POST /api/field/reports, as the phone's outbox sends it. */
async function postEntry(who, projectId, overrides = {}) {
  const body = {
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
  await request.post('/api/field/reports').set('Cookie', who.cookie).set('X-SRCA-Client', 'field').send(body).expect(201);
  return body;
}

/** An active School project; `real` makes it a published, non-example one. */
async function makeProject({ members = [], real = false } = {}) {
  seq += 1;
  const type = await db('project_types').where({ name: 'School / education' }).first();
  const [project] = await db('projects')
    .insert({
      slug: `sweep-final-time-${seq}`,
      name: `Sweep final time school ${seq}`,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: (await db('provinces').first('id')).id,
      area_label: 'Example area',
      public_lat: -9.43,
      public_lon: 159.95,
      start_date: addDays(today, -400),
      status: 'active',
      is_example: !real,
      is_published: real,
    })
    .returning('id');
  if (members.length) await db('project_assignments').insert(members.map((m) => ({ project_id: project.id, user_id: m.id })));
  return project.id;
}

describe('field To do: a sent post whose photos are still queued is compared with the last download', () => {
  const TODAY = '2026-12-01';
  // Monthly update owed for 1 Oct (id 11) and 1 Nov (id 12). The worker sent one Entry
  // from Add entry (no check-in ticked); the server linked it to 1 Oct on POST, and the
  // download after the send lists only 1 Nov, now late.
  const projects = [{ id: 1, name: 'A', checkins: [{ id: 12, dueDate: '2026-11-01', state: 'overdue', schedule: 'monthly', every: 1, form: 'entry' }] }];
  // The report stays in the outbox in state 'sent' while its photo waits (Wi-Fi only).
  const sentReport = (sentAt) => ({
    id: 'r1',
    projectId: 1,
    createdAt: '2026-12-01T08:59:00.000Z',
    state: 'sent',
    sentAt,
    payload: { form: 'entry', checkinIds: [], visitDate: TODAY, photoIds: ['p1'] },
  });

  test('sent before the last good run ended (phone clock): the download already counted it', () => {
    const covered = localCoverage({
      projects,
      today: TODAY,
      reports: [sentReport('2026-12-01T09:00:00.000Z')],
      lastSyncAt: '2026-12-01T06:00:05.000Z', // the server's clock, hours behind this phone
      lastSyncedAt: Date.parse('2026-12-01T09:00:10.000Z'),
    });
    assert.deepEqual([...covered], [], 'the post took 1 Oct on the server, not 1 Nov');
    const rows = todoItems({ projects, entries: [], today: TODAY, covered });
    assert.deepEqual(
      rows.map((r) => `${r.kind} ${r.checkinId}`),
      ['late 12'],
      '1 Nov is still owed and stays in To do',
    );
  });

  test('sent after the last good run (its download failed): it still covers one on the phone', () => {
    const covered = localCoverage({
      projects,
      today: TODAY,
      reports: [sentReport('2026-12-01T09:00:00.000Z')],
      lastSyncAt: '2026-12-01T08:00:00.000Z',
      lastSyncedAt: Date.parse('2026-12-01T08:59:30.000Z'),
    });
    assert.deepEqual([...covered], ['12']);
  });

  test('a phone with no finished run yet keeps counting a sent report as pending', () => {
    const covered = localCoverage({ projects, today: TODAY, reports: [sentReport('2026-12-01T09:00:00.000Z')], lastSyncAt: '2026-12-01T23:00:00.000Z', lastSyncedAt: 0 });
    assert.deepEqual([...covered], ['12'], 'never compared with the server clock');
  });
});

describe('field Settings: "Last sent" says which day when it was not today', () => {
  // Phone-local times: the phone's own calendar and clock decide "today".
  const now = new Date(2026, 11, 3, 16, 5);

  test('three days ago: the day and the time', () => {
    const monday = new Date(2026, 10, 30, 10, 42).getTime();
    const text = fieldUi.formatLastSent?.(monday, now);
    assert.equal(text, `${fieldUi.formatDay(monday)}, ${fieldUi.formatTime(monday)}`);
    assert.notEqual(text, fieldUi.formatTime(monday), 'not just "10:42"');
  });

  test('earlier today: the time alone', () => {
    const morning = new Date(2026, 11, 3, 0, 15).getTime();
    assert.equal(fieldUi.formatLastSent?.(morning, now), fieldUi.formatTime(morning));
  });
});

describe('quarterly report: the story window is on the staff time zone setting', () => {
  after(() => setSetting('staff_time_zone', config.staffTz));

  test('with the setting on Denver, a story published 30 Sep 16:00 Denver is in Q3, not Q4', async () => {
    assert.equal(config.staffTz, 'Pacific/Guadalcanal');
    const ps = await import('../../src/services/public-safe.js');
    const pid = await makeProject({ real: true });
    const staff = await signedInCookie(['editor']);
    const [consent] = await db('consent_records')
      .insert({ consenter_name: 'Example person', relationship: 'self', subject_kind: 'adult', allows_story: true, method: 'signed_paper', obtained_by: staff.id, obtained_at: new Date('2026-09-01T00:00:00Z') })
      .returning('id');
    // 22:00 UTC on 30 Sep: 1 Oct 09:00 in Honiara, but still 30 Sep (16:00) in Denver.
    const [s] = await db('stories').insert({ project_id: pid, consent_record_id: consent.id, status: 'published', published_by: staff.id, published_at: new Date('2026-09-30T22:00:00Z') }).returning('id');
    const [ver] = await db('story_versions').insert({ story_id: s.id, version_no: 1, title: 'Late on 30 September in Denver', body: 'A story.' }).returning('id');
    await db('stories').where({ id: s.id }).update({ published_version_id: ver.id });
    const titles = async (periodStart, periodEnd) => (await ps.collectFacts({ periodStart, periodEnd })).projects.find((p) => p.id === pid).stories.map((x) => x.title);

    await setSetting('staff_time_zone', 'America/Denver');
    assert.deepEqual(await titles('2026-07-01', '2026-09-30'), ['Late on 30 September in Denver'], 'Q3 on the Denver clock');
    assert.deepEqual(await titles('2026-10-01', '2026-12-31'), []);
    const { name } = await db('projects').where({ id: pid }).first('name');
    const ai = await ps.forAi({ periodStart: '2026-07-01', periodEnd: '2026-09-30' });
    assert.deepEqual(ai.projects.find((p) => p.name === name).stories.map((x) => x.title), ['Late on 30 September in Denver'], 'the AI facts use the same window');

    // Back on Honiara's clock, it is a Q4 story.
    await setSetting('staff_time_zone', 'Pacific/Guadalcanal');
    assert.deepEqual(await titles('2026-10-01', '2026-12-31'), ['Late on 30 September in Denver']);
  });
});

describe('staff correction: the visit date is bounded by today on the staff clock', () => {
  // Pago Pago (UTC-11) is always at least a day behind UTC+14, the phones' "latest date
  // anywhere on Earth": its tomorrow is never in the future there, at any hour of the
  // day this test runs. In Honiara the same gap opens every evening from 21:00.
  let worker;
  let admin;
  let projectId;
  let staffToday;
  before(async () => {
    await resetRateLimits();
    await setSetting('staff_time_zone', 'Pacific/Pago_Pago');
    staffToday = (await db.raw('select srca_today()::text as d')).rows[0].d;
    worker = await signedInCookie(['field']);
    admin = await session(['admin']);
    projectId = await makeProject({ members: [worker] });
  });
  after(() => setSetting('staff_time_zone', config.staffTz));

  test('tomorrow on the staff clock is refused, with the message under the date', async () => {
    const sent = await postEntry(worker, projectId, { visitDate: staffToday });
    const tomorrow = addDays(staffToday, 1);
    const res = await form(admin, `/admin/entries/${sent.id}/edit`, { expectedVersion: 1, visitDate: tomorrow, note: 'Corrected' });
    const row = await db('field_reports').where({ id: sent.id }).first('visit_date', 'version');
    assert.deepEqual(row, { visit_date: staffToday, version: 1 }, 'nothing saved');
    assert.equal(res.status, 422);
    assert.match(res.text, /id="edit-visit-date-error">Enter the day of the visit: a date from 2000 up to today\.</);

    const edit = await page(admin, `/admin/entries/${sent.id}/edit`).expect(200);
    assert.match(edit.text, new RegExp(`name="visitDate" type="date" required max="${staffToday}"`), 'the date picker stops at the staff today');

    await form(admin, `/admin/entries/${sent.id}/edit`, { expectedVersion: 1, visitDate: staffToday, note: 'Corrected' }).expect(303);
  });

  test('a phone post already dated ahead of the staff day can still be corrected without moving its date', async () => {
    const tomorrow = addDays(staffToday, 1);
    const sent = await postEntry(worker, projectId, { visitDate: tomorrow });
    const edit = await page(admin, `/admin/entries/${sent.id}/edit`).expect(200);
    assert.match(edit.text, new RegExp(`name="visitDate" type="date" required max="${tomorrow}" value="${tomorrow}"`), 'the picker offers the entry’s own date');
    await form(admin, `/admin/entries/${sent.id}/edit`, { expectedVersion: 1, visitDate: tomorrow, note: 'Note corrected' }).expect(303);
    const row = await db('field_reports').where({ id: sent.id }).first('visit_date', 'note', 'version');
    assert.deepEqual(row, { visit_date: tomorrow, note: 'Note corrected', version: 2 });
  });
});

describe('staff invite: the link\u2019s end is a moment, with its time and zone', () => {
  // Invite emails go to a stand-in SES client so the test can read their text. The
  // address is on SRCA's own domain: reserved example domains are never handed to SES.
  const sent = [];
  before(() =>
    email.setEmailTransportForTests({
      mode: 'ses',
      sesClient: {
        async send(cmd) {
          sent.push(cmd.input);
          return { MessageId: `test-${sent.length}` };
        },
      },
    }),
  );
  after(() => email.setEmailTransportForTests());

  test('the email and the Team list print the hour the link stops working', async () => {
    const admin = await session(['admin']);
    const to = `final-time-${process.pid}@solomonriseandcare.org`;
    await form(admin, '/admin/team/invite', { email: to, role: 'editor' }).expect(303);
    const invite = await db('invites').where({ email: to }).first('expires_at');
    const user = await db('users').where({ email: to }).first('id');
    const until = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: config.staffTz, timeZoneName: 'long' }).format(invite.expires_at);
    assert.match(until, /\d:\d\d\sPM|\d:\d\d\sAM/);

    const text = sent.findLast((m) => m.Destination.ToAddresses[0] === to).Content.Simple.Body.Text.Data;
    assert.ok(text.includes(`The link works until ${until}.`), `the email gives the time: ${/The link works until [^\n]*/.exec(text)?.[0]}`);
    const list = await page(admin, `/admin/team?person=${user.id}`).expect(200);
    assert.ok(list.text.includes(`link works until ${until}`), 'the Team list says the same');
    // Activity's record of the invite, on the admin's one clock ("Dec 10, 2026, 4:42 PM").
    const audit = await db('audit_log').where({ action: 'user.invite', entity_id: String(user.id) }).orderBy('id', 'desc').first('id');
    const shown = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: config.staffTz }).format(invite.expires_at);
    const activity = await page(admin, `/admin/activity/${audit.id}`).expect(200);
    assert.ok(activity.text.includes(`Link works until ${shown}.`), 'Activity gives the time too');
  });
});
