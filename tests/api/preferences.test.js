// Per-person preferences (src/services/preferences.js, table user_preferences) and the
// staff-notification recipients built on them (src/services/notify.js, base):
// role defaults when nothing is stored, each save writing only its own columns, the
// field app's last-write-wins language and text size, the admin display locals that
// never break a page, and who gets each kind of staff email.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() makes one account per role with createUser() (MFA off, since
// these tests call the services directly). The few HTTP checks use signedInCookie()
// sessions. Email goes through the test transport (only logged), so notifyStaff can be
// checked without sending anything.
// Why it matters: these preferences decide who is emailed about new inquiries, entries
// and help messages. A wrong default or a lost choice would either flood people with
// email or leave a message unanswered.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser, signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const prefs = await import('../../src/services/preferences.js');
const notify = await import('../../src/services/notify.js');
const settings = await import('../../src/services/settings.js');
const email = await import('../../src/services/email.js');

const people = {};
before(async () => {
  for (const role of ['admin', 'editor', 'viewer', 'field']) people[role] = await createUser({ roles: [role], mfa: false });
});
after(() => email.setEmailTransportForTests());

// A person's stored preferences row, and the kinds of email in a preferences answer.
const row = (userId) => db('user_preferences').where({ user_id: userId }).first();
const kindsOf = (p) => Object.keys(p.notify).sort();

// With nothing stored, each person gets the defaults of their role: admins are told
// about inquiries, entries, field app help and the weekly summary.
describe('role defaults (nothing stored)', () => {
  test('admins get inquiries, entries, field app help and the weekly summary, not applications', async () => {
    const p = await prefs.getPreferences(people.admin);
    assert.equal(p.stored, false);
    assert.deepEqual(p.notify, {
      inquiries: { on: true, isDefault: true },
      entries: { on: true, isDefault: true },
      field_help: { on: true, isDefault: true },
      applications: { on: false, isDefault: true },
      weekly_summary: { on: true, isDefault: true },
    });
    assert.deepEqual(p.display, { textSize: 'normal', highContrast: false, reduceMotion: false });
    assert.deepEqual(p.field, { language: 'en', textSize: 'normal', updatedAt: null });
  });

  test('everyone else gets nothing, and sees only the kinds their role can receive', async () => {
    const editor = await prefs.getPreferences(people.editor);
    // Final polish D4 and R23: a Website editor acts on no inquiry, entry or application
    // and holds no dashboard.view (weekly summary), so no staff email is theirs.
    assert.deepEqual(kindsOf(editor), []);
    const viewer = await prefs.getPreferences(people.viewer);
    assert.deepEqual(kindsOf(viewer), ['inquiries', 'weekly_summary']);
    assert.ok(Object.values(viewer.notify).every((n) => n.on === false));
    assert.deepEqual(kindsOf(await prefs.getPreferences(people.field)), []);
  });

  test('notifyDefault and the kinds table', () => {
    assert.equal(prefs.notifyDefault('inquiries', ['admin']), true);
    assert.equal(prefs.notifyDefault('applications', ['admin']), false);
    assert.equal(prefs.notifyDefault('inquiries', ['editor', 'viewer']), false);
    assert.equal(prefs.notifyDefault('weekly_summary', ['field', 'admin']), true);
    assert.throws(() => prefs.notifyDefault('nope', ['admin']), /Unknown notification kind/);
    assert.deepEqual(Object.keys(prefs.NOTIFY_KINDS), ['inquiries', 'entries', 'field_help', 'applications', 'weekly_summary']);
    for (const k of Object.values(prefs.NOTIFY_KINDS)) assert.match(k.column, /^notify_[a-z_]+$/);
    assert.equal(prefs.NOTIFY_KINDS.weekly_summary.capability, 'dashboard.view');
    // Each kind names its email, so a staff email's off link knows its preference (D5).
    for (const [kind, k] of Object.entries(prefs.NOTIFY_KINDS)) assert.equal(prefs.KIND_BY_TEMPLATE[k.template], kind);
    assert.deepEqual([...prefs.FIELD_LANGUAGES], ['en', 'pis']);
    assert.deepEqual([...prefs.TEXT_SIZES], ['small', 'normal', 'large']);
  });
});

// Turning one kind on or off writes only that choice; null goes back to the role
// default. Unknown kinds are refused with a 400, never a 500.
describe('notifications', () => {
  test('switching on and off, and null going back to the role default', async () => {
    const admin = await createUser({ roles: ['admin'], mfa: false });
    let p = await prefs.setNotificationPreferences(admin, { applications: true, inquiries: false });
    assert.deepEqual(p.notify.applications, { on: true, isDefault: false });
    assert.deepEqual(p.notify.inquiries, { on: false, isDefault: false });
    assert.deepEqual(p.notify.entries, { on: true, isDefault: true }, 'untouched kinds keep the default');
    assert.equal(p.stored, true);
    const stored = await row(admin.id);
    assert.equal(stored.notify_entries, null, 'only the changed columns are written');
    p = await prefs.setNotificationPreferences(admin, { inquiries: null });
    assert.deepEqual(p.notify.inquiries, { on: true, isDefault: true });
  });

  test('a kind the person cannot receive, or that does not exist, is refused and nothing is written', async () => {
    const viewer = await createUser({ roles: ['viewer'], mfa: false });
    await assert.rejects(prefs.setNotificationPreferences(viewer, { inquiries: true, entries: true }), { status: 400, code: 'unknown_notification' });
    await assert.rejects(prefs.setNotificationPreferences(viewer, { surprise: true }), { status: 400 });
    await assert.rejects(prefs.setNotificationPreferences(viewer, { inquiries: 'yes' }), { status: 400, code: 'invalid_preferences' });
    assert.equal(await row(viewer.id), undefined);
  });

  test('names of Object.prototype members are unknown kinds (a 400, never a 500)', async () => {
    const admin = await createUser({ roles: ['admin'], mfa: false });
    for (const kind of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf']) {
      const patch = JSON.parse(`{"${kind}": true}`);
      // zod drops a "__proto__" key from a record (nothing to write); the others are refused.
      if (kind === '__proto__') await prefs.setNotificationPreferences(admin, patch);
      else await assert.rejects(prefs.setNotificationPreferences(admin, patch), { status: 400, code: 'unknown_notification' }, kind);
      assert.throws(() => prefs.notifyDefault(kind, ['admin']), /Unknown notification kind/, kind);
      await assert.rejects(notify.staffRecipients(kind), /Unknown notification kind/, kind);
      assert.equal(prefs.notifyKind(kind), null, kind);
    }
    assert.equal(prefs.notifyKind('inquiries'), prefs.NOTIFY_KINDS.inquiries);
    assert.equal(await row(admin.id), undefined);
  });
});

// Admin display choices are saved without touching notifications or the field app's
// choices, and reading them can never break a page.
describe('display (admin)', () => {
  test('saving Display keeps notifications and the field app choices', async () => {
    const admin = await createUser({ roles: ['admin'], mfa: false });
    await prefs.setNotificationPreferences(admin, { weekly_summary: false });
    await prefs.setFieldPreferences(admin, { language: 'pis', textSize: 'large' });
    const display = await prefs.setDisplayPreferences(admin, { textSize: 'large', highContrast: true, reduceMotion: true });
    assert.deepEqual(display, { textSize: 'large', highContrast: true, reduceMotion: true });
    const p = await prefs.getPreferences(admin);
    assert.deepEqual(p.notify.weekly_summary, { on: false, isDefault: false });
    assert.equal(p.field.language, 'pis');
    assert.equal(p.field.textSize, 'large');
    // Part of the choices: the rest stay.
    assert.deepEqual(await prefs.setDisplayPreferences(admin, { highContrast: false }), { textSize: 'large', highContrast: false, reduceMotion: true });
    assert.deepEqual(await prefs.displayPrefsFor(admin.id), { textSize: 'large', highContrast: false, reduceMotion: true });
  });

  test('an invalid choice is a 422 naming the field, and nothing is written', async () => {
    const editor = await createUser({ roles: ['editor'], mfa: false });
    await assert.rejects(prefs.setDisplayPreferences(editor, { textSize: 'huge' }), (err) => {
      assert.equal(err.status, 422);
      assert.equal(err.code, 'invalid');
      assert.ok(err.details.fields.textSize);
      return true;
    });
    await assert.rejects(prefs.setDisplayPreferences(editor, { highContrast: 'on' }), { status: 422 });
    await assert.rejects(prefs.setDisplayPreferences(editor, { colour: 'red' }), { status: 422 });
    assert.equal(await row(editor.id), undefined);
    assert.deepEqual(await prefs.displayPrefsFor(editor.id), { textSize: 'normal', highContrast: false, reduceMotion: false });
  });

  test('adminDisplayLocals: the person’s choices, or the defaults (never an error)', async () => {
    const viewer = await createUser({ roles: ['viewer'], mfa: false });
    await prefs.setDisplayPreferences(viewer, { textSize: 'small', reduceMotion: true });
    const call = async (req) => {
      const res = { locals: {} };
      let nextArg = 'not called';
      await prefs.adminDisplayLocals(req, res, (arg) => (nextArg = arg));
      assert.equal(nextArg, undefined, 'next() without an error');
      return res.locals.adminDisplay;
    };
    assert.deepEqual(await call({ user: { id: viewer.id } }), { textSize: 'small', highContrast: false, reduceMotion: true });
    assert.deepEqual(await call({ user: null }), { textSize: 'normal', highContrast: false, reduceMotion: false });
    assert.deepEqual(await call({ user: { id: 99_999_999 } }), { textSize: 'normal', highContrast: false, reduceMotion: false });
  });

  test('admin pages still answer for someone with stored choices', async () => {
    const { id, cookie } = await signedInCookie(['admin']);
    await prefs.setDisplayPreferences({ id }, { textSize: 'large', highContrast: true });
    const res = await request.get('/admin/team').set('Cookie', cookie);
    assert.ok(res.status < 400, `status ${res.status}`);
  });
});

// The phone can change language and text size offline and sync later. The latest change
// wins by the time it was made, and a phone with a wrong clock can't move it into the
// past or the future.
describe('field app language and text size (last write wins)', () => {
  test('a later change applies; an older one is ignored and the stored values come back', async () => {
    const field = await createUser({ roles: ['field'], mfa: false });
    const t1 = new Date(Date.now() - 60_000);
    const t0 = new Date(Date.now() - 120_000);
    const first = await prefs.setFieldPreferences(field, { language: 'pis', textSize: 'large', changedAt: t1 });
    assert.deepEqual([first.applied, first.language, first.textSize, first.updatedAt.toISOString()], [true, 'pis', 'large', t1.toISOString()]);
    const stale = await prefs.setFieldPreferences(field, { language: 'en', changedAt: t0 });
    assert.deepEqual([stale.applied, stale.language, stale.textSize], [false, 'pis', 'large']);
    const later = await prefs.setFieldPreferences(field, { language: 'en', changedAt: new Date().toISOString() });
    assert.deepEqual([later.applied, later.language, later.textSize], [true, 'en', 'large'], 'a change of language alone keeps the size');
    const same = await prefs.setFieldPreferences(field, { textSize: 'small', changedAt: later.updatedAt });
    assert.equal(same.applied, true, 'the same moment again (a retried send) applies');
  });

  test('a phone clock in the future counts as now, so later changes still win', async () => {
    const field = await createUser({ roles: ['field'], mfa: false });
    const future = await prefs.setFieldPreferences(field, { textSize: 'large', changedAt: new Date(Date.now() + 365 * 864e5) });
    assert.equal(future.applied, true);
    assert.ok(future.updatedAt.getTime() <= Date.now() + 1000);
    const next = await prefs.setFieldPreferences(field, { textSize: 'normal' });
    assert.equal(next.applied, true);
    assert.equal(next.textSize, 'normal');
  });

  test('a missing moment (null or empty) counts as now, never as 1970', async () => {
    const field = await createUser({ roles: ['field'], mfa: false });
    await prefs.setFieldPreferences(field, { textSize: 'large', changedAt: new Date(Date.now() - 60_000) });
    for (const changedAt of [null, '']) {
      const out = await prefs.setFieldPreferences(field, { textSize: changedAt === null ? 'small' : 'normal', changedAt });
      assert.equal(out.applied, true, JSON.stringify(changedAt));
      assert.ok(Date.now() - out.updatedAt.getTime() < 60_000, 'stored as now');
    }
    const epoch = await prefs.setFieldPreferences(field, { language: 'pis', changedAt: Date.now() });
    assert.equal(epoch.applied, true, 'epoch milliseconds are a moment too');
  });

  test('bad values are a 422 and nothing is written', async () => {
    const field = await createUser({ roles: ['field'], mfa: false });
    for (const bad of [{ language: 'pij' }, { textSize: 'tiny' }, { changedAt: 'yesterday-ish' }, { changedAt: true }, { changedAt: {} }, { extra: 1 }]) {
      await assert.rejects(prefs.setFieldPreferences(field, bad), { status: 422 }, JSON.stringify(bad));
    }
    assert.equal(await row(field.id), undefined);
  });

  test('a user is required', async () => {
    await assert.rejects(prefs.getPreferences(null), /a user with an id/);
    await assert.rejects(prefs.setFieldPreferences({ id: 'x' }, {}), /a user with an id/);
  });
});

// Who gets each staff email: by capability, the person's own choice or their role's
// default, active accounts only, no repeats, and never nobody (a team alert with no
// recipient goes to every active admin).
describe('staff notification recipients (services/notify.js)', () => {
  const INBOX = 'Team.Inbox@Example.org';
  beforeEach(() => settings.clearSettingsCache());

  test('capability, choice or role default, active accounts only, team inbox for team alerts, no repeats', async () => {
    // A clean slate: only the people this test creates are active.
    await db('users').update({ status: 'disabled' }).where('status', 'active');
    const admin = await createUser({ roles: ['admin'], mfa: false, email: `boss-${process.pid}@example.org` });
    const quietAdmin = await createUser({ roles: ['admin'], mfa: false });
    await prefs.setNotificationPreferences(quietAdmin, { inquiries: false, entries: false });
    // R23: a Website editor gets no staff email, so the person who chose applications is
    // an admin who turned the rest off.
    const editor = await createUser({ roles: ['admin'], mfa: false });
    await prefs.setNotificationPreferences(editor, { inquiries: false, field_help: false, weekly_summary: false, entries: true, applications: true });
    const viewer = await createUser({ roles: ['viewer'], mfa: false });
    await prefs.setNotificationPreferences(viewer, { inquiries: true });
    const disabled = await createUser({ roles: ['admin'], mfa: false, status: 'disabled' });
    void disabled;
    // The team inbox is also a person's address, in another case: sent once.
    await settings.setSetting('notification_email', admin.email.toUpperCase(), admin);

    const to = async (kind) => (await notify.staffRecipients(kind)).map((r) => r.to.toLowerCase()).sort();
    assert.deepEqual(await to('inquiries'), [admin.email, viewer.email].sort(), 'the inbox equals the admin: once');
    assert.deepEqual(await to('entries'), [admin.email, editor.email].sort(), 'entries never go to the team inbox');
    assert.deepEqual(await to('applications'), [admin.email, editor.email].sort(), 'the inbox (= admin) plus the admin who chose it');
    assert.deepEqual(await to('field_help'), [admin.email, quietAdmin.email].sort());
    assert.deepEqual(await to('weekly_summary'), [admin.email, quietAdmin.email].sort());

    const [first] = await notify.staffRecipients('entries');
    assert.deepEqual(Object.keys(first).sort(), ['name', 'roles', 'to', 'userId']);

    await settings.setSetting('notification_email', INBOX, admin);
    assert.ok((await to('inquiries')).includes(INBOX.toLowerCase()));
    assert.ok(!(await to('entries')).includes(INBOX.toLowerCase()));
    const inbox = (await notify.staffRecipients('field_help')).find((r) => r.userId === null);
    assert.deepEqual(inbox, { to: INBOX, name: null, userId: null, roles: [] });
  });

  test('a Website editor is neither offered nor sent the weekly summary (final polish D4)', async () => {
    const editor = await createUser({ roles: ['editor'], mfa: false });
    assert.ok(!('weekly_summary' in (await prefs.getPreferences(editor)).notify), 'not offered');
    await assert.rejects(prefs.setNotificationPreferences(editor, { weekly_summary: true }), (err) => err.status === 400);
    // Even a choice stored before the change sends nothing.
    await db('user_preferences').insert({ user_id: editor.id, notify_weekly_summary: true }).onConflict('user_id').merge();
    const to = (await notify.staffRecipients('weekly_summary')).map((r) => r.userId);
    assert.ok(!to.includes(editor.id), 'not sent');
    const summary = await notify.buildWeeklySummary();
    assert.ok(!summary.recipients.some((r) => r.to === editor.email));
  });

  test('a team alert that would reach nobody goes to every active admin', async () => {
    await db('users').update({ status: 'disabled' }).where('status', 'active');
    const admin = await createUser({ roles: ['admin'], mfa: false });
    await prefs.setNotificationPreferences(admin, { field_help: false, applications: false });
    await settings.setSetting('notification_email', null, admin);
    assert.deepEqual((await notify.staffRecipients('field_help')).map((r) => r.to), [admin.email]);
    assert.deepEqual((await notify.staffRecipients('applications')).map((r) => r.to), [admin.email]);
    await prefs.setNotificationPreferences(admin, { entries: false });
    assert.deepEqual(await notify.staffRecipients('entries'), [], 'not a team alert: nobody means nobody');
  });

  test('notifyStaff sends the kind’s template to each recipient after commit, and never throws', async () => {
    await db('users').update({ status: 'disabled' }).where('status', 'active');
    const admin = await createUser({ roles: ['admin'], mfa: false });
    await settings.setSetting('notification_email', 'inbox@example.org', admin);
    email.setEmailTransportForTests({ mode: 'log' });
    const statuses = await notify.notifyStaff('field_help', {
      data: { name: 'Mere Field', link: 'https://solomonriseandcare.org/admin/team/help' },
      related: { type: 'field_help', id: 7 },
    });
    assert.deepEqual(statuses, ['logged', 'logged']);
    const logged = await db('email_log').where({ related_type: 'field_help', related_id: '7' }).orderBy('id');
    assert.deepEqual(logged.map((r) => r.template_key), ['field_help_notification', 'field_help_notification']);
    assert.deepEqual(logged.map((r) => r.to_email).sort(), [admin.email, 'inbox@example.org'].sort());
    assert.equal(logged[0].subject, 'Field app help: a message from Mere Field');
    assert.deepEqual(await notify.notifyStaff('nope'), [], 'a programming mistake is logged, not thrown');
    assert.equal(notify.NOTIFY_TEMPLATES.entries, 'entries_to_review');
    assert.deepEqual(Object.keys(notify.NOTIFY_TEMPLATES).sort(), Object.keys(notify.NOTIFY_KINDS).sort());
  });
});
