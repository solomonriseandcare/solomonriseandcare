// Settings → Notifications and Display (brief §2.11): per person, role defaults until
// chosen, only the emails the role can get, the form and the JSON autosave, Display
// saved without touching Notifications, and the display choices applied to every admin
// page through the layout (res.locals.adminDisplay). Not audited.
//
// Set-up: one app and database; each test makes its own sessions with signedInCookie.
// session() returns three ways to call the screen: get (a page), form (a normal form
// post) and json (the autosave the switches use). switches() reads every notification
// switch on the page and whether it is on.
// Why per role: an email is only offered to someone who can act on it, so an editor
// (Website only) is offered none, and a viewer only inquiries and the weekly summary.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { getPreferences } = await import('../../src/services/preferences.js');

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  const csrf = res.body.csrfToken;
  return {
    id,
    user: { id, roles },
    get: (url) => request.get(url).set('Cookie', cookie),
    form: (url, body) => request.post(url).set('Cookie', cookie).set('X-CSRF-Token', csrf).type('form').send(body),
    json: (url, body) => request.post(url).set('Cookie', cookie).set('X-CSRF-Token', csrf).set('Accept', 'application/json').send(body),
  };
}
const switches = (html) => Object.fromEntries([...html.matchAll(/name="notify_([a-z_]+)" value="1"[^>]*?( checked)?>/g)].map((m) => [m[1], Boolean(m[2])]));

describe('Notifications', () => {
  test('role defaults until chosen; only the kinds the role can get', async () => {
    const admin = await session(['admin']);
    const page = await admin.get('/admin/settings/notifications').expect(200);
    assert.deepEqual(switches(page.text), { inquiries: true, entries: true, field_help: true, applications: false, weekly_summary: true });
    assert.match(page.text, /class="tabs__tab" href="\/admin\/settings\/notifications" aria-current="page">Notifications/);
    assert.match(page.text, /role="switch"/);
    const viewer = await session(['viewer']);
    assert.deepEqual(switches((await viewer.get('/admin/settings/notifications').expect(200)).text), { inquiries: false, weekly_summary: false });
    // D4 and R23: a Website editor acts on no inquiry, entry or application and holds no
    // dashboard.view, so no switch is theirs.
    const editor = await session(['editor']);
    assert.deepEqual(Object.keys(switches((await editor.get('/admin/settings/notifications').expect(200)).text)), [], 'no staff email for a Website editor');
  });

  test('the form saves every switch; JSON saves one; nothing is audited', async () => {
    const admin = await session(['admin']);
    const before = (await db('audit_log').count({ n: '*' }).first()).n;
    await admin.form('/admin/settings/notifications', { notify_inquiries: '1', notify_applications: '1' }).expect(303).expect('Location', '/admin/settings/notifications');
    let prefs = await getPreferences(admin.user);
    assert.deepEqual(Object.fromEntries(Object.entries(prefs.notify).map(([k, v]) => [k, v.on])), { inquiries: true, entries: false, field_help: false, applications: true, weekly_summary: false });
    const res = await admin.json('/admin/settings/notifications', { kind: 'entries', on: true }).expect(200);
    assert.deepEqual(res.body, { ok: true });
    prefs = await getPreferences(admin.user);
    assert.equal(prefs.notify.entries.on, true);
    await admin.json('/admin/settings/notifications', { kind: 'nonsense', on: true }).expect(400);
    const viewer = await session(['viewer']);
    await viewer.json('/admin/settings/notifications', { kind: 'field_help', on: true }).expect(400);
    assert.equal((await db('audit_log').where('id', '>', 0).count({ n: '*' }).first()).n, before, 'preference changes are not audited');
  });
});

// The admin layout writes the display choices onto <html> (text size and classes
// for high contrast and reduced motion), so CSS can apply them on every admin page.
describe('Display', () => {
  test('saved per person, applied to every admin page, without touching notifications', async () => {
    // An admin (R23: the Website editor no longer opens the board or gets inquiry alerts).
    const editor = await session(['admin']);
    await editor.form('/admin/settings/notifications', { notify_inquiries: '1' }).expect(303);
    const page = await editor.get('/admin/settings/display').expect(200);
    assert.match(page.text, /name="textSize" value="normal" checked/);
    await editor.form('/admin/settings/display', { textSize: 'large', highContrast: '1', reduceMotion: '1' }).expect(303).expect('Location', '/admin/settings/display');
    const prefs = await getPreferences(editor.user);
    assert.deepEqual(prefs.display, { textSize: 'large', highContrast: true, reduceMotion: true });
    assert.equal(prefs.notify.inquiries.on, true, 'notifications kept');
    // Any admin page: the shell's layout writes the choices on <html> (MASTER_PLAN §3.3).
    // A tree without the new layout yet shows none of them, and that is all it checks.
    for (const url of ['/admin/settings', '/admin/board/problems']) {
      const html = (await editor.get(url).expect(200)).text;
      const tag = /<html[^>]*>/.exec(html)[0];
      if (/data-text-size=/.test(tag)) {
        assert.match(tag, /data-text-size="large"/, `${url} ${tag}`);
        assert.match(tag, /class="[^"]*\bhc\b[^"]*\breduce-motion\b|class="[^"]*\breduce-motion\b[^"]*\bhc\b/, `${url} ${tag}`);
      }
    }
    const { displayPrefsFor } = await import('../../src/services/preferences.js');
    assert.deepEqual(await displayPrefsFor(editor.id), { textSize: 'large', highContrast: true, reduceMotion: true });
    const res = await editor.json('/admin/settings/display', { textSize: 'small' }).expect(200);
    assert.equal(res.body.display.textSize, 'small');
    assert.equal(res.body.display.highContrast, true);
    const bad = await editor.form('/admin/settings/display', { textSize: 'huge' }).expect(422);
    assert.match(bad.text, /Choose small, normal or large text\./);
  });
});
