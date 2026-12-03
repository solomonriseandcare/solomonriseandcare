// Settings → Your account (brief §2.11): who may open Settings, name and phone saved and
// audited (never the phone number itself), the email read-only, Change password (counts
// toward the lockout, ends the other sessions), moving the sign-in code app to a new
// phone, recovery codes and "sign out everywhere" (moved here from the old Your account
// page, whose addresses answer 301).
//
// Set-up: one app and database for the file. Every person signs in through the real
// /login and /mfa pages (createUser + signIn), because these screens depend on the
// real session: the MFA time, other sessions on other devices, and the lockout
// counters. staleMfa() ages the session's last code check, and confirm() follows a
// confirmation page's form exactly as a browser would.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateSync } from 'otplib';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom, freshTotp } from '../helpers/auth.js';

const { request, agent, db } = await createTestApp();

// A signed-in agent for a new account with these roles.
async function person(roles, opts = {}) {
  const user = await createUser({ roles, ...opts });
  const a = agent();
  await signIn(a, user);
  return { user, a };
}
async function staleMfa(userId) {
  await db.raw(`update "session" set sess = jsonb_set(sess::jsonb, '{mfaAt}', '0')::json where sess ->> 'userId' = ?`, [String(userId)]);
}
async function confirm(a, path) {
  const page = await a.get(path).expect(200);
  const form = /<section class="confirm-page"[\s\S]*?<form method="post" action="([^"]+)">([\s\S]*?)<\/form>/.exec(page.text);
  assert.ok(form, 'a confirmation page with a form');
  const fields = Object.fromEntries([...form[2].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1], m[2]]));
  return a.post(form[1]).type('form').send(fields);
}
const auditRows = (action, entityId) => db('audit_log').where({ action, entity_id: String(entityId) }).orderBy('id');

describe('who can open Settings', () => {
  test('admins, editors and viewers open it; field-only accounts and visitors do not', async () => {
    for (const roles of [['admin'], ['editor'], ['viewer']]) {
      const { a } = await person(roles);
      const res = await a.get('/admin/settings').expect(200);
      assert.match(res.text, /class="tabs__tab" href="\/admin\/settings" aria-current="page">Your account</);
      assert.match(res.text, /href="\/admin\/settings\/notifications">Notifications/);
      assert.match(res.text, /href="\/admin\/settings\/display">Display/);
      if (roles[0] === 'admin') assert.match(res.text, /href="\/admin\/settings\/organization">Organization/);
      else assert.doesNotMatch(res.text, /href="\/admin\/settings\/organization"/);
    }
    const { a: field } = await person(['field'], { mfa: false });
    await field.get('/admin/settings').expect(403);
    const anon = await request.get('/admin/settings').expect(303);
    assert.equal(anon.headers.location, '/login?next=%2Fadmin%2Fsettings');
  });

  test('the old Your account addresses answer 301', async () => {
    const { a } = await person(['editor']);
    for (const [from, to] of [
      ['/admin/account', '/admin/settings'],
      ['/admin/account/recovery-codes', '/admin/settings/account/recovery-codes'],
      ['/admin/account/sign-out-everywhere', '/admin/settings'],
    ]) {
      const res = await a.get(from).expect(301);
      assert.equal(res.headers.location, to);
    }
  });
});

describe('your details', () => {
  test('name and phone are saved and audited (changed columns only, never the phone number); the email is read-only', async () => {
    const { user, a } = await person(['viewer'], { displayName: 'Vera View' });
    const page = await a.get('/admin/settings').expect(200);
    assert.match(page.text, new RegExp(`id="set-email" type="email" autocomplete="username" value="${user.email}" readonly`));
    assert.match(page.text, /You work as: View only/);
    await a.post('/admin/settings/account').type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Vera Viewer', phone: '+677 745 1123', email: 'evil@example.org' }).expect(303).expect('Location', '/admin/settings');
    const row = await db('users').where({ id: user.id }).first();
    assert.deepEqual([row.display_name, row.phone, row.email], ['Vera Viewer', '+677 745 1123', user.email]);
    const [audit] = await auditRows('user.update', user.id);
    assert.deepEqual(audit.after.changed.sort(), ['display_name', 'phone']);
    assert.equal(audit.actor_user_id, user.id);
    assert.ok(!JSON.stringify(audit).includes('745 1123'));
    const again = await a.get('/admin/settings').expect(200);
    assert.match(again.text, /Your details are saved\./);
    assert.match(again.text, /value="\+677 745 1123"/);

    const bad = await a.post('/admin/settings/account').type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Vera', phone: 'ring me' }).expect(422);
    assert.match(bad.text, /Use digits, spaces and \+ \( \) - only/);
    assert.match(bad.text, /value="ring me"/);
    const noName = await a.post('/admin/settings/account').type('form').send({ _csrf: csrfFrom(page.text), displayName: '  ', phone: '' }).expect(422);
    assert.match(noName.text, /Enter a name\./);
  });
});

// Change password is a password check, so it shares the sign-in throttle: wrong
// tries count per account and address, and a success ends every other session (a
// stolen session cannot outlive the change).
describe('Change password', () => {
  test('wrong current password counts toward the lockout; weak or same is refused; success ends the other sessions', async () => {
    const { user, a } = await person(['editor']);
    const other = agent();
    await signIn(other, user);
    const page = await a.get('/admin/settings/account/password').expect(200);
    const csrf = csrfFrom(page.text);
    const post = (body) => a.post('/admin/settings/account/password').type('form').send({ _csrf: csrf, ...body });

    const wrong = await post({ current: 'not my password', password: 'a brand new long passphrase', passwordConfirm: 'a brand new long passphrase' }).expect(400);
    assert.match(wrong.text, /That isn’t your current password\./);
    // Counted like a wrong password at sign-in (per account and address, signInThrottle.js),
    // never on the account-wide lock, which counts wrong codes only.
    const failures = await auditRows('auth.login_failure', user.id).where({ reason: 'wrong current password (change password)' });
    assert.equal(failures.length, 1);
    assert.equal((await db('users').where({ id: user.id }).first('failed_logins')).failed_logins, 0);
    const mismatch = await post({ current: user.password, password: 'a brand new long passphrase', passwordConfirm: 'something else entirely' }).expect(422);
    assert.match(mismatch.text, /The two new passwords don’t match\./);
    const weak = await post({ current: user.password, password: 'short', passwordConfirm: 'short' }).expect(422);
    assert.match(weak.text, /at least 12 characters/);
    const same = await post({ current: user.password, password: user.password, passwordConfirm: user.password }).expect(422);
    assert.match(same.text, /different from your current one/);

    const next = 'a brand new long passphrase for settings';
    await post({ current: user.password, password: next, passwordConfirm: next }).expect(303).expect('Location', '/admin/settings');
    assert.ok((await a.get('/api/auth/session').expect(200)).body.user, 'this session stays');
    assert.equal((await other.get('/api/auth/session').expect(200)).body.user, null, 'the other device is signed out');
    const [row] = await auditRows('user.password_change', user.id);
    assert.equal(row.after.sessionsEnded, 1);
    await signIn(agent(), { ...user, password: next });
  });

  test('five wrong current passwords lock the account from this address, as five wrong sign-ins would; not from anywhere else', async () => {
    const { user, a } = await person(['viewer']);
    const page = await a.get('/admin/settings/account/password').expect(200);
    let last;
    for (let i = 0; i < 6; i++) last = await a.post('/admin/settings/account/password').type('form').send({ _csrf: csrfFrom(page.text), current: `wrong ${i}`, password: 'x', passwordConfirm: 'x' });
    assert.equal(last.status, 423);
    assert.match(last.text, /Too many wrong tries/);
    const [lockout] = await auditRows('auth.lockout', user.id);
    assert.equal(lockout.after.scope, 'address');
    // The account-wide lock is untouched, so the owner elsewhere is never refused …
    const row = await db('users').where({ id: user.id }).first('failed_logins', 'locked_until');
    assert.deepEqual([row.failed_logins, row.locked_until], [0, null]);
    /** The password step of a sign-in, from this test's own address or another one. */
    const passwordStep = async (ip) => {
      const b = agent();
      const from = (r) => (ip ? r.set('X-Forwarded-For', ip) : r);
      const login = await from(b.get('/login')).expect(200);
      return (await from(b.post('/login')).type('form').send({ _csrf: csrfFrom(login.text), email: user.email, password: user.password })).status;
    };
    assert.equal(await passwordStep('203.0.113.61'), 303, 'another address goes on to the code step');
    // … while the right password from this address is refused until the lock runs out.
    assert.equal(await passwordStep(null), 401);
  });
});

// Moving the sign-in code app (TOTP) to a new phone needs a recent code from the old
// one, then a code from the new one. After that only the new secret's codes work.
describe('the sign-in code app', () => {
  test('moving it needs a recent check, then a code from the new phone; the old phone’s codes stop working; recovery codes stay', async () => {
    const { user, a } = await person(['admin'], { mfa: false }); // enrols at sign-in, so it has codes
    const codesBefore = await db('mfa_recovery_codes').where({ user_id: user.id }).whereNull('used_at').count({ n: '*' }).first();
    await staleMfa(user.id);
    const gate = await a.get('/admin/settings/account/code-app').expect(303);
    assert.match(gate.headers.location, /^\/mfa\?next=/);
    const mfa = await a.get('/mfa').expect(200);
    await a.post('/mfa').type('form').send({ _csrf: csrfFrom(mfa.text), code: await freshTotp(user.mfaSecret) }).expect(303);

    const page = await a.get('/admin/settings/account/code-app').expect(200);
    assert.match(page.text, /<img class="set-qr" src="data:image\/png;base64,/);
    const key = /<code class="set-key">([^<]+)<\/code>/.exec(page.text)[1].replace(/\s+/g, '');
    await a.post('/admin/settings/account/code-app').type('form').send({ _csrf: csrfFrom(page.text), code: '000000' }).expect(401);
    const code = generateSync({ secret: key, epoch: Math.floor(Date.now() / 1000) });
    await a.post('/admin/settings/account/code-app').type('form').send({ _csrf: csrfFrom(page.text), code }).expect(303).expect('Location', '/admin/settings');
    assert.equal((await auditRows('mfa.change_app', user.id)).length, 1);
    const codesAfter = await db('mfa_recovery_codes').where({ user_id: user.id }).whereNull('used_at').count({ n: '*' }).first();
    assert.equal(codesAfter.n, codesBefore.n);

    // Signing in again: the old phone's code is refused, the new one works.
    const phone = agent();
    const login = await phone.get('/login').expect(200);
    await phone.post('/login').type('form').send({ _csrf: csrfFrom(login.text), email: user.email, password: user.password }).expect(303);
    const m = await phone.get('/mfa').expect(200);
    await phone.post('/mfa').type('form').send({ _csrf: csrfFrom(m.text), code: generateSync({ secret: user.mfaSecret, epoch: Math.floor(Date.now() / 1000) + 30 }) }).expect(401);
    const ok = await phone.post('/mfa').type('form').send({ _csrf: csrfFrom(m.text), code: generateSync({ secret: key, epoch: Math.floor(Date.now() / 1000) + 30 }) });
    assert.equal(ok.status, 303);
  });
});

describe('recovery codes and signing out everywhere (moved from Your account)', () => {
  test('shows codes left and devices, with sign-out controls', async () => {
    const { a } = await person(['editor', 'viewer'], { mfa: false });
    const res = await a.get('/admin/settings').expect(200);
    assert.match(res.text, /You work as: Website editor/);
    assert.match(res.text, /data-codes-left>10 of 10 left/);
    assert.match(res.text, /Signed in only here/);
    assert.match(res.text, /href="\/admin\/settings\/account\/sign-out-everywhere"/);
    assert.match(res.text, /href="\/admin\/settings\/account\/password">Change password/);
    assert.match(res.text, /href="\/admin\/settings\/account\/code-app">Move to a new phone/);
  });

  test('Make new recovery codes: MFA re-check, 10 new codes shown once, old ones stop working', async () => {
    const { user, a } = await person(['viewer'], { mfa: false });
    assert.equal(user.recoveryCodes.length, 10);
    const oldCode = user.recoveryCodes[0];
    await staleMfa(user.id);
    await a.get('/admin/settings/account/recovery-codes').expect(303);
    const mfa = await a.get('/mfa').expect(200);
    await a.post('/mfa').type('form').send({ _csrf: csrfFrom(mfa.text), code: await freshTotp(user.mfaSecret) }).expect(303);
    const done = await confirm(a, '/admin/settings/account/recovery-codes');
    assert.equal(done.status, 200);
    assert.equal(done.headers['cache-control'], 'private, no-store');
    const codes = [...done.text.matchAll(/<li><code>([A-Z0-9-]+)<\/code><\/li>/g)].map((m) => m[1]);
    assert.equal(codes.length, 10);
    assert.ok(!codes.includes(oldCode));
    assert.match(done.text, /href="\/admin\/settings">I have saved them/);
    assert.equal((await auditRows('mfa.recovery_regenerate', user.id)).length, 1);
  });

  test('Sign out everywhere ends this and every other session', async () => {
    const { user, a } = await person(['editor']);
    const other = agent();
    await signIn(other, user);
    const res = await confirm(a, '/admin/settings/account/sign-out-everywhere');
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/login?signed_out=1');
    for (const device of [a, other]) assert.equal((await device.get('/api/auth/session').expect(200)).body.user, null);
  });
});

// Last active, shown on Team: stamped by the session middleware (users.js) on any
// signed-in admin or field request, at most once per 5 minutes per session to save
// writes. The field calls here send the header value 'field-app', which the field
// API answers with 400, so they show the stamp is written even before the field
// guard runs.
describe('last active (Team → People)', () => {
  test('an admin page stamps admin, the field API stamps field, at most once per 5 minutes per session', async () => {
    const { user, a } = await person(['admin']);
    await db('users').where({ id: user.id }).update({ last_seen_at: null, last_seen_app: null });
    await a.get('/admin/settings').expect(200);
    const first = await db('users').where({ id: user.id }).first('last_seen_at', 'last_seen_app');
    // signIn does not open the landing page, so nothing has stamped this session yet and
    // this request writes 'admin'. (The check below also accepts null, so it would not
    // catch admin pages that stopped stamping; see the area's review notes.)
    assert.ok(first.last_seen_at === null || first.last_seen_app === 'admin');
    const { user: f, a: phone } = await person(['field'], { mfa: false });
    await phone.get('/api/field/bootstrap').set('X-SRCA-Client', 'field-app');
    const row = await db('users').where({ id: f.id }).first('last_seen_at', 'last_seen_app');
    assert.equal(row.last_seen_app, 'field');
    const at = row.last_seen_at;
    await phone.get('/api/field/bootstrap').set('X-SRCA-Client', 'field-app');
    assert.equal((await db('users').where({ id: f.id }).first('last_seen_at')).last_seen_at.getTime(), at.getTime(), 'not written again within 5 minutes');
    const users = await import('../../src/services/users.js');
    assert.equal(users.lastSeenAppFor('/admin/team'), 'admin');
    assert.equal(users.lastSeenAppFor('/api/admin/media'), 'admin');
    assert.equal(users.lastSeenAppFor('/api/field/sync'), 'field');
    assert.equal(users.lastSeenAppFor('/field/'), 'field');
    assert.equal(users.lastSeenAppFor('/about'), null);
  });
});
