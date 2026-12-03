// Sign-in, lockout, rate limit, MFA, recovery codes, invites, sessions and the audit
// trail (§4, §9.11, §10.10, §15).
//
// This is the main test file for staff and field authentication. It covers:
//   - the sign-in pages (/login, /mfa, /mfa/recovery, /invite) and the session API
//     (/api/auth/session) that the admin and the field app read to know who is signed in;
//   - src/services/users.js (passwords, TOTP, recovery codes, invites, roles, status);
//   - src/services/signInThrottle.js and src/middleware/rateLimits.js (lockout and limits);
//   - requireRecentMfa in src/middleware/auth.js and safeNext in src/routes/auth.js;
//   - the audit service and scripts/create-admin.mjs.
//
// Set-up: createTestApp() gives this file its own throw-away Postgres database (built
// from db/roles.sql, schema.sql and seed.sql) and an app bound to it. The src/ modules
// are imported dynamically only after that, because src/config.js reads DB_NAME once.
// Accounts come from createUser() in tests/helpers/auth.js; signIn() walks the real
// pages (GET /login, POST /login, /mfa), so every signed-in test also exercises CSRF,
// session regeneration and MFA. The network is blocked for the whole run by
// scripts/offline.mjs (npm test), so nothing here can send mail or call out.
//
// The main groups prove that: the password alone grants nothing; failures look the
// same whether or not the account exists; lockout counts per account and address and
// cannot be raced; each TOTP code works once; invites are single-use, expire, and die
// when the account's roles or status change; field sessions last 30 days and staff
// sessions 12 hours; sign-out (and sign-out everywhere) really ends sessions; and the
// audit log is append-only with credentials masked.

import { test, describe, beforeEach } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import express from 'express';
import session from 'express-session';
import supertest from 'supertest';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, signOut, totp, freshTotp, csrfFrom, getCsrfToken } from '../helpers/auth.js';

const { request, agent, db } = await createTestApp();
const users = await import('../../src/services/users.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { setSetting, getSetting } = await import('../../src/services/settings.js');
const { requireRecentMfa } = await import('../../src/middleware/auth.js');
const { safeNext } = await import('../../src/routes/auth.js');

const { resetSignInThrottle } = await import('../../src/services/signInThrottle.js');

// Each test starts with fresh limiter and per-address lock counts; the code lockout
// lives in the database and is per account, and every test makes its own accounts.
beforeEach(() => {
  resetSignInThrottle();
  return resetRateLimits();
});

// The session id a response set, if any (undefined when it set no session cookie).
const sidOf = (res) => (res.headers['set-cookie'] ?? []).map((c) => /^srca\.sid=([^;]+)/.exec(c)?.[1]).find(Boolean);
// Audit rows for one action, optionally for one entity, oldest first.
const auditRows = (action, entityId) =>
  db('audit_log').where({ action, ...(entityId ? { entity_id: String(entityId) } : {}) }).orderBy('id');

// session.expire is connect-pg-simple's `timestamp without time zone`, written in the
// database's time zone, so compare it with the database's clock rather than Node's.
async function sessionSecondsLeft(userId) {
  const row = await db('session')
    .whereRaw("sess ->> 'userId' = ?", [String(userId)])
    .first(db.raw('extract(epoch from expire - localtimestamp)::float as secs'));
  return row.secs;
}

// Only the password step: fetch the form for a CSRF token, then post it. Tests that need
// a fully signed-in agent use signIn() instead; this one stops before the code step.
async function postLogin(a, email, password, extra = {}) {
  const page = await a.get('/login').expect(200);
  return a.post('/login').type('form').send({ _csrf: csrfFrom(page.text), email, password, ...extra });
}

// The basic password + code flow (§15). These pin down the things an attacker would
// probe first: a half-finished sign-in grants nothing, the session id is replaced at
// each step (no session fixation), failure messages never reveal whether an email
// exists, and next= can only send a person to a page on this site.
describe('sign-in', () => {
  test('admin signs in with password + code and lands on /admin', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    const { location } = await signIn(a, admin);
    assert.equal(location, '/admin');
    const me = await a.get('/api/auth/session').expect(200);
    assert.deepEqual(me.body.user, { id: admin.id, email: admin.email, displayName: admin.displayName, roles: ['admin'] });
    const row = await db('users').where({ id: admin.id }).first('last_login_at', 'failed_logins');
    assert.ok(row.last_login_at, 'last sign-in recorded');
    const success = await auditRows('auth.login_success', admin.id);
    assert.equal(success.length, 1);
    assert.equal(success[0].actor_user_id, admin.id);
    assert.equal(success[0].after.method, 'password+code');
    assert.match(success[0].ip_hash, /^[0-9a-f]{64}$/, 'IP stored only as a salted hash');
    assert.ok(!/127\.0\.0\.1|::1/.test(JSON.stringify(success[0])), 'no raw IP anywhere in the row');
    assert.ok(success[0].request_id);
  });

  test('the password alone grants nothing until the code is entered', async () => {
    const editor = await createUser({ roles: ['editor'] });
    const a = agent();
    const res = await postLogin(a, editor.email, editor.password);
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/mfa');
    await a.get('/admin').expect(303).expect('Location', '/login?next=%2Fadmin');
    const me = await a.get('/api/auth/session').expect(200);
    assert.equal(me.body.user, null);
  });

  // The sign-in form itself starts no session any more (its CSRF token is a visitor
  // cookie, csrf.js), so the session that must not survive is one that already existed
  // when the password was sent: here, an earlier sign-in left half-way.
  test('the session id changes at sign-in (and again when MFA completes)', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    const page = await a.get('/login').expect(200);
    assert.equal(sidOf(page), undefined, 'the sign-in form stores no session for a visitor');
    const first = await a.post('/login').type('form').send({ _csrf: csrfFrom(page.text), email: admin.email, password: admin.password }).expect(303);
    const before = sidOf(first);
    assert.ok(before, 'the password starts a (pending) session');
    const again = await a.get('/login').expect(200);
    const login = await a.post('/login').type('form').send({ _csrf: csrfFrom(again.text), email: admin.email, password: admin.password }).expect(303);
    const pending = sidOf(login);
    assert.ok(pending && pending !== before, 'regenerated after the password');
    const mfaPage = await a.get('/mfa').expect(200);
    const done = await a.post('/mfa').type('form').send({ _csrf: csrfFrom(mfaPage.text), code: await freshTotp(admin.mfaSecret) }).expect(303);
    const signedIn = sidOf(done);
    assert.ok(signedIn && signedIn !== pending, 'regenerated after MFA');
    // The session from before the password no longer exists in the store.
    const sid = decodeURIComponent(before).replace(/^s:/, '').split('.')[0];
    assert.equal((await db('session').where({ sid })).length, 0);
  });

  test('a wrong password gets the same generic message as an unknown email', async () => {
    const viewer = await createUser({ roles: ['viewer'] });
    const wrong = await postLogin(agent(), viewer.email, 'not the right password at all');
    const unknown = await postLogin(agent(), 'nobody-here@example.org', 'not the right password at all');
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    const message = (html) => /data-cms-key="auth\.login\.error"[^>]*>([^<]+)</.exec(html)?.[1];
    assert.ok(message(wrong.text));
    assert.equal(message(wrong.text), message(unknown.text));
    const failures = await db('audit_log').where({ action: 'auth.login_failure' }).whereIn('reason', ['wrong password', 'unknown account']);
    assert.ok(failures.length >= 2);
    assert.ok(failures.every((r) => r.actor_user_id === null && r.actor_label === 'sign-in attempt'));
    // The attempted email is never written to the audit log.
    assert.ok(!failures.some((r) => JSON.stringify(r).includes('nobody-here')));
  });

  test('email matching ignores case and surrounding spaces', async () => {
    const admin = await createUser({ roles: ['admin'], email: `Mixed.Case-${process.pid}@Example.org` });
    const res = await postLogin(agent(), `  ${admin.email.toUpperCase()} `, admin.password);
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/mfa');
  });

  // Only the disabled case is exercised here; an invited account has no password set
  // until it accepts (see the invites group below).
  test('disabled and invited accounts cannot sign in', async () => {
    const disabled = await createUser({ roles: ['editor'], status: 'disabled' });
    assert.equal((await postLogin(agent(), disabled.email, disabled.password)).status, 401);
    const reasons = (await auditRows('auth.login_failure', disabled.id)).map((r) => r.reason);
    assert.deepEqual(reasons, ['account disabled']);
  });

  test('a safe next= is honoured; other sites and sign-in pages are not', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const { location } = await signIn(agent(), admin, { next: '/admin/inquiries?status=new' });
    assert.equal(location, '/admin/inquiries?status=new');
    const evil = await signIn(agent(), admin, { next: '//evil.example/steal' });
    assert.equal(evil.location, '/admin');
    for (const bad of ['https://evil.example/', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/login', '/mfa?next=/x', '/ok\nbad']) {
      assert.equal(safeNext(bad), null, bad);
    }
    // Dot segments the URL parser removes, leaving "//evil.example" (sweep AUTH-1 / F1).
    for (const bad of ['/..//evil.example/', '/.//evil.example', '/%2e//evil.example', '/%2e%2e//evil.example', '/%2E%2e//evil.example', '/a/..//evil.example', '/admin/..//evil.example', '/%5cevil.example', '/LOGIN', '/x/../login']) {
      assert.equal(safeNext(bad), null, bad);
    }
    assert.equal(safeNext('/about#team'), '/about');
    assert.equal(safeNext('/admin/../admin/team'), '/admin/team');
  });

  test('the sign-in screens use the site\'s tab-title pattern and the versioned brand sheet (DP-18)', async () => {
    const page = await agent().get('/login').expect(200);
    assert.match(page.text, /<title>Staff sign-in · [^<]+<\/title>/);
    assert.match(page.text, /<link rel="stylesheet" href="\/brand\.css\?v=[0-9a-f]+">/);
    // Field staff sign in here too: the page names their app (DECISIONS §151).
    assert.match(page.text, /Sign in to the SRCA admin or Rise On The Go\./);
  });

  test('signing in again while signed in just redirects', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    await signIn(a, admin);
    await a.get('/login').expect(303).expect('Location', '/admin');
    // …and never to another site, however next= is dressed up (sweep AUTH-1 / F1).
    for (const next of ['/..//evil.example/', '/.//evil.example/phish', '/%2e%2e//evil.example', '/admin/..//evil.example', '//evil.example', '/\\evil.example']) {
      await a.get(`/login?next=${encodeURIComponent(next)}`).expect(303).expect('Location', '/admin');
    }
    await a.get(`/login?next=${encodeURIComponent('/admin/crm?x=1')}`).expect(303).expect('Location', '/admin/crm?x=1');
  });
});

// A staff account that follows a link to /field/ must not land on a field app it cannot
// use. It goes to its own admin start page with a one-time notice instead.
describe('an account without the field app that signs in from it (final sweep R-1)', () => {
  test('goes to the admin, which says why; a field account still goes to the field app', async () => {
    const editor = await createUser({ roles: ['editor'] });
    const a = agent();
    const { location } = await signIn(a, editor, { next: '/field/' });
    assert.equal(location, '/admin/website', 'a Website editor’s admin starts on the Website (R23)');
    const home = await a.get('/admin').redirects(3).expect(200);
    assert.match(home.text, /data-flash/);
    assert.match(home.text, /This account can(?:'|&#39;)t use Rise On The Go/);
    // Shown once.
    assert.doesNotMatch((await a.get('/admin').redirects(3).expect(200)).text, /This account can(?:'|&#39;)t use Rise On The Go/);
    // Already signed in: /login?next=/field/ says it too.
    await a.get('/login?next=%2Ffield%2F').expect(303).expect('Location', '/admin/website');
    assert.match((await a.get('/admin').redirects(3).expect(200)).text, /This account can(?:'|&#39;)t use Rise On The Go/);

    const both = await createUser({ roles: ['editor', 'field'] });
    assert.equal((await signIn(agent(), both, { next: '/field/' })).location, '/field/');
    const plain = agent();
    assert.equal((await signIn(plain, editor)).location, '/admin/website');
    assert.doesNotMatch((await plain.get('/admin').redirects(3).expect(200)).text, /This account can(?:'|&#39;)t use Rise On The Go/);
  });
});

// Field workers sign in on a phone that may be offline for weeks, so a field-only
// session rolls for 30 days; anyone with an admin-site role gets the 12-hour staff limit
// (§15). The require_mfa_for_field setting may let field-only accounts skip the code,
// but such a password-only session must end the moment it no longer fits the rule.
describe('field accounts', () => {
  test('field-only users land on /field/ with a 30-day rolling session', async () => {
    const field = await createUser({ roles: ['field'] });
    const a = agent();
    const { location } = await signIn(a, field);
    assert.equal(location, '/field/');
    // A later request renews the cookie with the same 30-day limit (§15 idle limit).
    const res = await a.get('/api/auth/session').expect(200);
    const cookie = res.headers['set-cookie']?.find((c) => c.startsWith('srca.sid=')) ?? '';
    const expires = Date.parse(/Expires=([^;]+)/i.exec(cookie)?.[1]);
    const cookieDays = (expires - Date.now()) / 86400000;
    assert.ok(cookieDays > 29.9 && cookieDays <= 30.001, `cookie renewed for 30 days (got ${cookieDays.toFixed(2)})`);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    const days = (await sessionSecondsLeft(field.id)) / 86400;
    assert.ok(days > 29.9 && days <= 30.001, `stored session lasts 30 days (got ${days.toFixed(2)})`);
  });

  test('staff sessions last 12 hours', async () => {
    const editor = await createUser({ roles: ['editor'] });
    await signIn(agent(), editor);
    const hours = (await sessionSecondsLeft(editor.id)) / 3600;
    assert.ok(hours > 11.9 && hours <= 12.01, `about 12 h (got ${hours.toFixed(2)})`);
  });

  test('with require_mfa_for_field off, a field-only account signs in with its password', async (t) => {
    const before = await getSetting('require_mfa_for_field');
    const admin = { id: (await createUser({ roles: ['admin'] })).id, roles: ['admin'] };
    await setSetting('require_mfa_for_field', false, admin);
    t.after(() => setSetting('require_mfa_for_field', before, admin));

    const field = await createUser({ roles: ['field'], mfa: false });
    const res = await postLogin(agent(), field.email, field.password);
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/field/');

    // Staff still need MFA whatever the setting says.
    const viewer = await createUser({ roles: ['viewer'], mfa: false });
    const staff = await postLogin(agent(), viewer.email, viewer.password);
    assert.equal(staff.headers.location, '/mfa');
  });

  describe('a password-only field session that no longer meets the MFA rule ends', () => {
    // A field account signed in with only its password (require_mfa_for_field turned off
    // for this test and restored afterwards by t.after). Returns the phone's agent.
    async function passwordOnlyFieldSession(t) {
      const before = await getSetting('require_mfa_for_field');
      const admin = { id: (await createUser({ roles: ['admin'] })).id, roles: ['admin'] };
      await setSetting('require_mfa_for_field', false, admin);
      t.after(() => setSetting('require_mfa_for_field', before, admin));
      const field = await createUser({ roles: ['field'], mfa: false });
      const phone = agent();
      assert.equal((await postLogin(phone, field.email, field.password)).headers.location, '/field/');
      assert.equal((await phone.get('/api/auth/session')).body.user.id, field.id, 'signed in with the password alone');
      await phone.get('/admin').expect(403);
      return { admin, field, phone };
    }

    test('when an admin-site role is added, the session does not reach the admin', async (t) => {
      const { field, phone } = await passwordOnlyFieldSession(t);
      await users.setUserRoles(field.id, ['field', 'editor'], null);
      const res = await phone.get('/admin');
      assert.equal(res.status, 303);
      assert.equal(res.headers.location, '/login?next=%2Fadmin');
      assert.equal((await phone.get('/api/auth/session')).body.user, null);
      // Signing in again now asks for the code app.
      assert.equal((await postLogin(agent(), field.email, field.password)).headers.location, '/mfa');
    });

    test('when require_mfa_for_field is switched back on (a lost phone), the session ends', async (t) => {
      const { admin, phone } = await passwordOnlyFieldSession(t);
      await setSetting('require_mfa_for_field', true, admin);
      assert.equal((await phone.get('/api/auth/session')).body.user, null);
      await phone.get('/api/admin/anything').expect(401);
    });
  });

  test('a field session that gains an admin-site role drops to the 12-hour staff limit', async () => {
    const field = await createUser({ roles: ['field'] });
    const phone = agent();
    await signIn(phone, field);
    assert.ok((await sessionSecondsLeft(field.id)) / 86400 > 29.9, '30 days while field-only');
    await users.setUserRoles(field.id, ['field', 'viewer'], null);
    // /admin is the Dashboard; the session is renewed.
    await phone.get('/admin').expect(200);
    const hours = (await sessionSecondsLeft(field.id)) / 3600;
    assert.ok(hours > 11.9 && hours <= 12.01, `12 h once they are staff (got ${hours.toFixed(2)})`);
  });
});

// Brute-force defences. There are three layers, and each test isolates one:
//   - the per-account lock (five wrong passwords or codes, 15 minutes), which lives in
//     signInThrottle.js for passwords (per account AND address) and in the users table
//     for codes (account-wide, since only a password holder can guess codes);
//   - the per-IP-and-email limit (10 failures per 15 minutes) and the per-IP limit
//     (30 failures), both in rateLimits.js;
//   - the rule that only failures count, so a busy office is never locked out.
// X-Forwarded-For stands in for different client addresses (the app trusts the proxy).
describe('lockout and rate limit', () => {
  // §15's five-failure, 15-minute lock now holds per account AND address (sweep AUTH-2 /
  // SB-1): the guesser is locked out, the owner on another connection is not.
  test('5 wrong passwords lock the account from that address for 15 minutes, even for the right password', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const from = (ip) => ({ ip, a: agent() });
    const login = async ({ ip, a }, password) => {
      const page = await a.get('/login').set('X-Forwarded-For', ip).expect(200);
      return a.post('/login').set('X-Forwarded-For', ip).type('form').send({ _csrf: csrfFrom(page.text), email: admin.email, password });
    };
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await login(from('192.0.2.1'), `wrong password number ${i}`)).status, 401);
    }
    const { lockedUntil, passwordKey } = await import('../../src/services/signInThrottle.js');
    const left = lockedUntil(passwordKey(admin.id, { ip: '192.0.2.1' })) - Date.now();
    assert.ok(left > 14 * 60 * 1000 && left <= 15 * 60 * 1000, 'locked for about 15 minutes');
    const locked = await login(from('192.0.2.1'), admin.password);
    assert.equal(locked.status, 401, 'correct password refused from the locked address');
    assert.match(locked.text, /data-cms-key="auth\.login\.error"/, 'same generic message');
    assert.equal((await auditRows('auth.lockout', admin.id)).length, 1);
    assert.equal((await auditRows('auth.login_failure', admin.id)).length, 6);
    assert.equal(await users.isLocked(admin.id), false, 'the account itself is not locked');
    assert.equal((await login(from('198.51.100.7'), admin.password)).headers.location, '/mfa', 'the owner elsewhere still signs in');

    // When the lock runs out, the count starts again: one more mistake does not re-lock.
    const { setSignInThrottleClock } = await import('../../src/services/signInThrottle.js');
    setSignInThrottleClock(() => Date.now() + 16 * 60 * 1000);
    assert.equal((await login(from('192.0.2.1'), 'one more wrong password')).status, 401);
    assert.equal((await login(from('192.0.2.1'), admin.password)).status, 303, 'works again after the lock ends');
  });

  test('a right password after four wrong ones does not lock, and wrong codes keep their own run', async () => {
    const editor = await createUser({ roles: ['editor'] });
    for (let i = 0; i < 4; i += 1) await postLogin(agent(), editor.email, `wrong password number ${i}`);
    // The fifth try is right: it must not trip the lock on its way to the code step.
    const a = agent();
    assert.equal((await postLogin(a, editor.email, editor.password)).headers.location, '/mfa');
    assert.equal(await users.isLocked(editor.id), false);
    // Wrong codes count account-wide (only someone with the password can make them),
    // and the password is not a reset button for code guessing: four wrong codes, the
    // right password again, then one more wrong code makes five and locks.
    const wrong = String((Number(totp(editor.mfaSecret)) + 500000) % 1000000).padStart(6, '0');
    const page = await a.get('/mfa').expect(200);
    for (let i = 0; i < 4; i += 1) await a.post('/mfa').type('form').send({ _csrf: csrfFrom(page.text), code: wrong }).expect(401);
    assert.equal(await users.isLocked(editor.id), false);
    const b = agent();
    assert.equal((await postLogin(b, editor.email, editor.password)).headers.location, '/mfa');
    const again = await b.get('/mfa').expect(200);
    await b.post('/mfa').type('form').send({ _csrf: csrfFrom(again.text), code: wrong }).expect(401);
    assert.equal(await users.isLocked(editor.id), true);
  });

  // A race test: twenty guesses fired at once. If the lock were checked and counted in
  // separate steps, several requests could pass the check before any was counted.
  test('parallel guesses cannot get past the lockout: at most 5 passwords or codes are checked', async () => {
    const victim = await createUser({ roles: ['admin'] });
    const a = agent();
    const page = await a.get('/login').expect(200);
    const token = csrfFrom(page.text);
    // From one address: the per-IP-and-email limit lets 10 through, and of those the
    // lock lets exactly five reach the password check.
    const guesses = Array.from({ length: 20 }, (_, i) =>
      a.post('/login').set('X-Forwarded-For', '203.0.113.1').type('form').send({ _csrf: token, email: victim.email, password: `parallel wrong guess ${i}` }),
    );
    const res = await Promise.all(guesses);
    assert.ok(res.every((r) => r.status === 401 || r.status === 429), res.map((r) => r.status).join());
    const checked = (await auditRows('auth.login_failure', victim.id)).filter((r) => r.reason === 'wrong password');
    assert.equal(checked.length, 5, 'exactly five passwords were compared');
    assert.equal((await auditRows('auth.lockout', victim.id)).length, 1);

    // The code step, attacker already holding the password.
    const coder = await createUser({ roles: ['editor'] });
    const b = agent();
    assert.equal((await postLogin(b, coder.email, coder.password)).headers.location, '/mfa');
    const mfa = await b.get('/mfa').expect(200);
    const right = Number(totp(coder.mfaSecret));
    const codes = Array.from({ length: 10 }, (_, i) => String((right + 1000 + i) % 1e6).padStart(6, '0'));
    await Promise.all(codes.map((code) => b.post('/mfa').type('form').send({ _csrf: csrfFrom(mfa.text), code })));
    const wrongCodes = (await auditRows('auth.login_failure', coder.id)).filter((r) => r.reason === 'wrong sign-in code');
    assert.equal(wrongCodes.length, 5, 'exactly five codes were checked');
    assert.equal(await users.isLocked(coder.id), true);
  });

  test('wrong MFA codes count toward the lockout', async () => {
    const editor = await createUser({ roles: ['editor'] });
    const a = agent();
    assert.equal((await postLogin(a, editor.email, editor.password)).status, 303);
    const page = await a.get('/mfa').expect(200);
    const token = csrfFrom(page.text);
    const wrong = (Number(totp(editor.mfaSecret)) + 500000) % 1000000;
    for (let i = 0; i < 5; i += 1) {
      await a.post('/mfa').type('form').send({ _csrf: token, code: String(wrong).padStart(6, '0') }).expect(401);
    }
    assert.equal((await auditRows('auth.lockout', editor.id)).length, 1);
    await a.post('/mfa').type('form').send({ _csrf: token, code: totp(editor.mfaSecret) }).expect(401);
  });

  test('sign-in is limited to 10 failures per 15 minutes per IP and email', async () => {
    const email = `nobody-${process.pid}@example.org`;
    const a = agent();
    const page = await a.get('/login').expect(200);
    const token = csrfFrom(page.text);
    for (let i = 0; i < 10; i += 1) {
      await a.post('/login').type('form').send({ _csrf: token, email, password: `guess number ${i}` }).expect(401);
    }
    const limited = await a.post('/login').type('form').send({ _csrf: token, email, password: 'guess eleven' }).expect(429);
    assert.match(limited.text, /data-cms-key="errors\.too_many\.title"/);
    assert.ok(limited.headers['retry-after'], 'tells the client when to retry');
    // A different email from the same IP is a different key for this limit.
    await a.post('/login').type('form').send({ _csrf: token, email: `other-${email}`, password: 'first try' }).expect(401);
  });

  test('one address cannot spray many accounts: 30 wrong credentials per 15 minutes per IP', async () => {
    const a = agent();
    const page = await a.get('/login').expect(200);
    const token = csrfFrom(page.text);
    const send = (i, ip = '198.51.100.7') =>
      a.post('/login').set('X-Forwarded-For', ip).type('form').send({ _csrf: token, email: `spray-${i}-${process.pid}@example.org`, password: 'Summer2026!!x' });
    for (let i = 0; i < 30; i += 1) assert.equal((await send(i)).status, 401, `guess ${i + 1}`);
    assert.equal((await send(30)).status, 429, 'the 31st wrong sign-in from that address is refused');
    assert.equal((await send(31, '198.51.100.8')).status, 401, 'another address is unaffected');
  });

  test('form mistakes on the invite page do not count toward the per-IP limit', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const inv = await users.createInvite({ email: `typo-${process.pid}@example.org`, roles: ['field'], invitedBy: admin.id }, null);
    const a = agent();
    const page = await a.get(`/invite/${inv.token}`).expect(200);
    // 9 too-short passwords: within the per-email limit, and not guesses at all.
    for (let i = 0; i < 9; i += 1) {
      await a.post(`/invite/${inv.token}`).type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Typo', password: 'short', passwordConfirm: 'short' }).expect(400);
    }
    const token = csrfFrom(page.text);
    for (let i = 0; i < 30; i += 1) {
      await a.post('/login').type('form').send({ _csrf: token, email: `count-${i}-${process.pid}@example.org`, password: 'not it at all' }).expect(401);
    }
    await a.post('/login').type('form').send({ _csrf: token, email: `count-x-${process.pid}@example.org`, password: 'not it at all' }).expect(429);
  });

  test('successful sign-ins do not use up the limit', async () => {
    const admin = await createUser({ roles: ['admin'] });
    for (let i = 0; i < 12; i += 1) {
      const res = await postLogin(agent(), admin.email, admin.password);
      assert.equal(res.status, 303, `sign-in ${i + 1}`);
    }
  });
});

// TOTP (the code app) and recovery codes (§15). Every staff account must have MFA. The
// secret is stored only encrypted and bound to its account id, recovery codes only as
// hashes, and each code (TOTP step or recovery code) is spent once it is used, so a code
// read over someone's shoulder cannot be replayed. requireRecentMfa asks again before
// sensitive actions such as exports when the last check is older than 15 minutes.
describe('MFA', () => {
  test('staff without MFA must enrol at first sign-in: QR, key, 10 hashed recovery codes', async () => {
    const viewer = await createUser({ roles: ['viewer'], mfa: false });
    const a = agent();
    assert.equal((await postLogin(a, viewer.email, viewer.password)).headers.location, '/mfa');
    const page = await a.get('/mfa').expect(200);
    assert.equal(page.headers['cache-control'], 'private, no-store');
    assert.match(page.text, /<img class="auth__qr" src="data:image\/png;base64,[A-Za-z0-9+/=]+"/);
    const secret = /id="mfa-secret">([^<]+)</.exec(page.text)[1].replace(/\s+/g, '');
    assert.match(secret, /^[A-Z2-7]{26,}$/);
    // Nothing is stored on the account until the code proves the app works.
    assert.equal((await db('users').where({ id: viewer.id }).first('mfa_enabled')).mfa_enabled, false);
    // The raw secret is not in the session table either.
    const sessions = await db('session').select('sess');
    assert.ok(!JSON.stringify(sessions).includes(secret));

    // A reload shows the same key, so nobody has to rescan.
    const again = await a.get('/mfa').expect(200);
    assert.equal(/id="mfa-secret">([^<]+)</.exec(again.text)[1].replace(/\s+/g, ''), secret);

    await a.post('/mfa').type('form').send({ _csrf: csrfFrom(page.text), code: '000000' }).expect(401);
    const done = await a.post('/mfa').type('form').send({ _csrf: csrfFrom(page.text), code: await freshTotp(secret) }).expect(200);
    const codes = [...done.text.matchAll(/<li><code>([A-Z0-9-]+)<\/code><\/li>/g)].map((m) => m[1]);
    assert.equal(codes.length, 10);
    assert.equal(new Set(codes).size, 10);
    assert.ok(codes.every((c) => /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(c)));

    const row = await db('users').where({ id: viewer.id }).first('mfa_enabled', 'mfa_secret_enc');
    assert.equal(row.mfa_enabled, true);
    assert.ok(!row.mfa_secret_enc.includes(secret), 'secret stored encrypted');
    assert.equal(users.decryptSecret(row.mfa_secret_enc, viewer.id), secret);
    assert.throws(() => users.decryptSecret(row.mfa_secret_enc, viewer.id + 1), 'ciphertext is bound to its account');
    const stored = await db('mfa_recovery_codes').where({ user_id: viewer.id });
    assert.equal(stored.length, 10);
    assert.ok(stored.every((r) => /^[0-9a-f]{64}$/.test(r.code_hash) && !codes.includes(r.code_hash)));
    assert.equal((await auditRows('mfa.enrol', viewer.id)).length, 1);

    // The enrol page signed them in.
    assert.equal((await a.get('/api/auth/session').expect(200)).body.user.id, viewer.id);
  });

  test('making new recovery codes replaces the old ones', async () => {
    const editor = await createUser({ roles: ['editor'], mfa: false });
    await signIn(agent(), editor);
    const fresh = await users.regenerateRecoveryCodes(editor.id, null);
    assert.equal(fresh.length, 10);
    assert.equal((await users.useRecoveryCode(editor.id, editor.recoveryCodes[0], null)).ok, false, 'old code no longer works');
    assert.equal((await users.useRecoveryCode(editor.id, fresh[0], null)).ok, true);
    assert.equal((await auditRows('mfa.recovery_regenerate', editor.id)).length, 1);
    const noMfa = await createUser({ roles: ['field'], mfa: false });
    await assert.rejects(users.regenerateRecoveryCodes(noMfa.id, null), { code: 'mfa_not_enabled' });
  });

  test('codes from one step either side are accepted, older ones are not', async () => {
    const { secret } = { secret: (await createUser({ roles: ['admin'] })).mfaSecret };
    assert.equal(users.checkTotp(secret, totp(secret)), true);
    assert.equal(users.checkTotp(secret, totp(secret, -1)), true);
    assert.equal(users.checkTotp(secret, totp(secret, 1)), true);
    assert.equal(users.checkTotp(secret, totp(secret, -3)), false);
    assert.equal(users.checkTotp(secret, 'abcdef'), false);
  });

  test('a sign-in code works once (RFC 6238 §5.2): replaying it from another pending sign-in gets 401', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const pending = async () => {
      const a = agent();
      assert.equal((await postLogin(a, admin.email, admin.password)).headers.location, '/mfa');
      return { a, csrf: csrfFrom((await a.get('/mfa').expect(200)).text) };
    };
    const owner = await pending();
    const attacker = await pending();
    const code = await freshTotp(admin.mfaSecret);
    await owner.a.post('/mfa').type('form').send({ _csrf: owner.csrf, code }).expect(303);
    await attacker.a.post('/mfa').type('form').send({ _csrf: attacker.csrf, code }).expect(401);
    assert.equal((await attacker.a.get('/api/auth/session')).body.user, null);
    // Steps only move forward: the previous code, still inside its ±30 s window, is spent too.
    await attacker.a.post('/mfa').type('form').send({ _csrf: attacker.csrf, code: totp(admin.mfaSecret, -1) }).expect(401);

    // Sent at the same moment, exactly one of two identical codes gets through.
    const [x, y] = [await pending(), await pending()];
    const next = await freshTotp(admin.mfaSecret);
    const both = await Promise.all([x, y].map((p) => p.a.post('/mfa').type('form').send({ _csrf: p.csrf, code: next })));
    assert.deepEqual(both.map((r) => r.status).sort(), [303, 401]);
  });

  test('the code that finishes MFA set-up is spent, so it cannot sign in again', async () => {
    const editor = await createUser({ roles: ['editor'], mfa: false });
    await signIn(agent(), editor); // enrols with a fresh code
    const { mfa_last_step: step } = await db('users').where({ id: editor.id }).first('mfa_last_step');
    assert.ok(Number.isInteger(step) && step > 0, 'the enrolment step is stored');
    const a = agent();
    await postLogin(a, editor.email, editor.password);
    const page = await a.get('/mfa').expect(200);
    const replay = (await import('otplib')).generateSync({ secret: editor.mfaSecret, epoch: step * 30 });
    await a.post('/mfa').type('form').send({ _csrf: csrfFrom(page.text), code: replay }).expect(401);
  });

  test('a recovery code signs in once and only once', async () => {
    const editor = await createUser({ roles: ['editor'], mfa: false });
    await signIn(agent(), editor); // enrols, capturing the recovery codes
    assert.equal(editor.recoveryCodes.length, 10);
    const [code] = editor.recoveryCodes;

    const useCode = async (value) => {
      const a = agent();
      assert.equal((await postLogin(a, editor.email, editor.password)).status, 303);
      const page = await a.get('/mfa/recovery').expect(200);
      return { a, res: await a.post('/mfa/recovery').type('form').send({ _csrf: csrfFrom(page.text), code: value }) };
    };

    // Typed in lower case with spaces instead of dashes still works.
    const first = await useCode(code.toLowerCase().replace(/-/g, ' '));
    assert.equal(first.res.status, 303);
    assert.equal(first.res.headers.location, '/admin/website', 'a Website editor’s start (R23)');
    assert.equal((await first.a.get('/api/auth/session')).body.user.id, editor.id);
    const used = await auditRows('mfa.recovery_used', editor.id);
    assert.equal(used.length, 1);
    assert.equal(used[0].after.remaining, 9);

    const second = await useCode(code);
    assert.equal(second.res.status, 401, 'the same code is refused the second time');
    assert.equal((await second.a.get('/api/auth/session')).body.user, null);
    assert.equal(await users.remainingRecoveryCodes(editor.id), 9);
  });

  test('requireRecentMfa sends signed-in users through /mfa?next= and back', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    await signIn(a, admin);
    // Age the MFA check in the stored session.
    await db.raw(`update "session" set sess = jsonb_set(sess::jsonb, '{mfaAt}', to_jsonb(?::bigint))::json where sess ->> 'userId' = ?`, [
      Date.now() - 16 * 60 * 1000,
      String(admin.id),
    ]);
    const page = await a.get('/mfa?next=%2Fadmin%2Fcrm%2Fexport').expect(200);
    assert.match(page.text, /data-cms-key="auth\.mfa\.recheck_intro"/);
    // A way out that is not the page that asked (it would ask again), on both screens
    // (final sweep DP-20); the sign-in cancel link is for signing in only.
    const cancel = /<a\b[^>]*data-cms-key="auth\.mfa\.recheck_cancel_link"[^>]*>/;
    assert.match(page.text, cancel);
    assert.match(cancel.exec(page.text)[0], /href="\/admin"/);
    assert.doesNotMatch(page.text, /data-cms-key="auth\.mfa\.cancel_link"/);
    const recovery = await a.get('/mfa/recovery?next=%2Fadmin%2Fcrm%2Fexport').expect(200);
    assert.match(recovery.text, cancel);
    const res = await a.post('/mfa').type('form').send({ _csrf: csrfFrom(page.text), code: await freshTotp(admin.mfaSecret), next: '/admin/crm/export' }).expect(303);
    assert.equal(res.headers.location, '/admin/crm/export');
    const sess = await db('session').whereRaw("sess ->> 'userId' = ?", [String(admin.id)]).first('sess');
    assert.ok(Date.now() - sess.sess.mfaAt < 60 * 1000, 'mfaAt refreshed');
  });

  // The guard on its own, in a tiny Express app with a fake signed-in user, so the test
  // controls mfaAt exactly through a header instead of waiting 15 minutes.
  test('requireRecentMfa: fresh check passes; stale check redirects pages and 403s APIs', async () => {
    const mini = express();
    mini.use(session({ secret: 'test-secret-test-secret-test-secret', resave: false, saveUninitialized: false }));
    mini.use((req, res, next) => {
      req.user = { id: 1, email: 'a@example.org', displayName: 'A', roles: ['admin'], mfaEnabled: true };
      req.session.mfaAt = Number(req.get('X-Test-MfaAt') || 0);
      next();
    });
    const guard = requireRecentMfa(15);
    mini.get('/admin/export', guard, (req, res) => res.send('ok'));
    mini.post('/admin/export', guard, (req, res) => res.send('ok'));
    mini.get('/api/admin/export', guard, (req, res) => res.json({ ok: true }));
    const r = supertest(mini);
    await r.get('/admin/export').set('X-Test-MfaAt', String(Date.now() - 60 * 1000)).expect(200);
    const stale = String(Date.now() - 16 * 60 * 1000);
    await r.get('/admin/export?x=1').set('X-Test-MfaAt', stale).expect(303).expect('Location', '/mfa?next=%2Fadmin%2Fexport%3Fx%3D1');
    await r.post('/admin/export').set('X-Test-MfaAt', stale).set('Referer', 'http://127.0.0.1/admin/crm').set('Host', '127.0.0.1').expect(303).expect('Location', '/mfa?next=%2Fadmin%2Fcrm');
    const api = await r.get('/api/admin/export').set('X-Test-MfaAt', stale).expect(403);
    assert.equal(api.body.error.code, 'mfa_required');
  });
});

// Sign-up is by invite only (§9.11). An invite is a one-time link valid for 7 days; only
// a hash of its token is stored. Accepting sets the name and password and grants the
// roles, then MFA set-up is forced before the account can do anything. An open link is
// withdrawn when the account is disabled or its roles change, so an old link can never
// hand back access that an admin has since removed.
describe('invites', () => {
  async function invite(email, roles, invitedBy) {
    return users.createInvite({ email, roles, invitedBy }, null);
  }

  test('accepting sets name and password, grants the invite roles, then forces MFA', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const email = `new-${process.pid}@example.org`;
    const inv = await invite(email, ['editor', 'field'], admin.id);
    assert.match(inv.url, /\/invite\/[A-Za-z0-9_-]{43}$/);

    // Only a hash of the token is stored; the user row is visible as "invited".
    const stored = await db('invites').where({ id: inv.inviteId }).first();
    assert.notEqual(stored.token_hash, inv.token);
    assert.ok(!JSON.stringify(stored).includes(inv.token));
    assert.equal((await db('users').where({ email }).first('status')).status, 'invited');
    const days = (stored.expires_at.getTime() - Date.now()) / 86400000;
    assert.ok(days > 6.9 && days <= 7, 'valid for 7 days');

    const a = agent();
    const page = await a.get(`/invite/${inv.token}`).expect(200);
    assert.match(page.text, new RegExp(`value="${email}"`));
    const accepted = await a
      .post(`/invite/${inv.token}`)
      .type('form')
      .send({ _csrf: csrfFrom(page.text), displayName: '  Ruth  Example ', password: 'a garden of tall coconut palms', passwordConfirm: 'a garden of tall coconut palms' })
      .expect(303);
    assert.equal(accepted.headers.location, '/mfa');
    // Not usable before MFA.
    assert.equal((await a.get('/api/auth/session')).body.user, null);

    const mfaPage = await a.get('/mfa').expect(200);
    const secret = /id="mfa-secret">([^<]+)</.exec(mfaPage.text)[1].replace(/\s+/g, '');
    await a.post('/mfa').type('form').send({ _csrf: csrfFrom(mfaPage.text), code: await freshTotp(secret) }).expect(200);
    const me = (await a.get('/api/auth/session')).body.user;
    assert.equal(me.email, email);
    assert.equal(me.displayName, 'Ruth Example');
    assert.deepEqual(me.roles, ['editor', 'field']);

    const user = await db('users').where({ email }).first();
    assert.equal(user.status, 'active');
    assert.ok(user.password_hash.startsWith('$2'), 'bcrypt hash');
    const grants = await db('user_roles').where({ user_id: user.id });
    assert.ok(grants.every((g) => g.granted_by === admin.id), 'granted by the inviter');
    assert.ok((await db('invites').where({ id: inv.inviteId }).first()).accepted_at);
    const audits = (await db('audit_log').where({ entity_type: 'user', entity_id: String(user.id) }).orderBy('id')).map((r) => r.action);
    for (const action of ['user.invite', 'user.invite_accept', 'user.role_grant', 'mfa.enrol', 'auth.login_success']) {
      assert.ok(audits.includes(action), `audited ${action}`);
    }

    // The link works once.
    await agent().get(`/invite/${inv.token}`).expect(410);
  });

  test('expired, unknown and replaced invite links are refused', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const email = `late-${process.pid}@example.org`;
    const inv = await invite(email, ['viewer'], admin.id);
    await db('invites').where({ id: inv.inviteId }).update({ expires_at: db.raw("now() - interval '1 minute'") });
    const res = await agent().get(`/invite/${inv.token}`).expect(410);
    assert.match(res.text, /data-cms-key="auth\.invite_invalid\.title"/);
    // Posting to it fails too (the form is fetched from a fresh page for its token).
    const a = agent();
    const page = await a.get('/invite').expect(200);
    await a.post(`/invite/${inv.token}`).type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Late', password: 'a garden of tall coconut palms', passwordConfirm: 'a garden of tall coconut palms' }).expect(410);
    assert.equal((await db('users').where({ email }).first('status')).status, 'invited');

    await agent().get(`/invite/${'x'.repeat(43)}`).expect(410);

    // A newer invite replaces the older one.
    const first = await invite(`twice-${process.pid}@example.org`, ['viewer'], admin.id);
    const second = await invite(`twice-${process.pid}@example.org`, ['viewer'], admin.id);
    await agent().get(`/invite/${first.token}`).expect(410);
    await agent().get(`/invite/${second.token}`).expect(200);
  });

  test('invites to existing accounts are refused unless deliberately re-issued', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const existing = await createUser({ roles: ['viewer'] });
    await assert.rejects(invite(existing.email, ['viewer'], admin.id), { code: 'user_exists' });
    // The re-issue path (command line / "send a new invite") resets password and MFA on use.
    const inv = await users.createInvite({ email: existing.email, roles: ['viewer'], invitedBy: admin.id, allowExisting: true }, null);
    const old = agent();
    await signIn(old, existing);
    const a = agent();
    const page = await a.get(`/invite/${inv.token}`).expect(200);
    await a.post(`/invite/${inv.token}`).type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Viewer Again', password: 'brand new and quite long phrase', passwordConfirm: 'brand new and quite long phrase' }).expect(303);
    const row = await db('users').where({ id: existing.id }).first('mfa_enabled');
    assert.equal(row.mfa_enabled, false, 'MFA must be set up again');
    assert.equal((await old.get('/api/auth/session')).body.user, null, 'old sessions ended');
  });

  // Posts the accept form for a token, using a CSRF token from the generic /invite page
  // (the token-specific page would already answer 410 for a dead link).
  async function acceptForm(a, token, password = 'a brand new and long passphrase') {
    const page = await a.get('/invite').expect(200);
    return a.post(`/invite/${token}`).type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Came Back', password, passwordConfirm: password });
  }

  test('disabling an account ends its open sign-up link, and a disabled account cannot accept one', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const bob = await createUser({ roles: ['editor'] });
    const inv = await users.createInvite({ email: bob.email, roles: ['editor'], invitedBy: admin.id, allowExisting: true }, null);
    await users.setUserStatus(bob.id, 'disabled', null);
    await agent().get(`/invite/${inv.token}`).expect(410);
    const a = agent();
    // The form posts with a token from a fresh page of its own session.
    const page = await a.get('/invite').expect(200);
    await a.post(`/invite/${inv.token}`).type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Bob', password: 'bob is back with a long phrase', passwordConfirm: 'bob is back with a long phrase' }).expect(410);
    assert.equal((await db('users').where({ id: bob.id }).first('status')).status, 'disabled');
    const withdrawn = await auditRows('user.invite_withdraw', bob.id);
    assert.equal(withdrawn.length, 1);
    assert.equal(withdrawn[0].reason, 'account disabled');

    // No new link while disabled: enabling is a separate, deliberate step.
    await assert.rejects(users.createInvite({ email: bob.email, roles: ['editor'], invitedBy: admin.id, allowExisting: true }, null), { code: 'account_disabled' });
    // Even a link that somehow stayed open is refused at acceptance.
    await users.setUserStatus(bob.id, 'active', null);
    const late = await users.createInvite({ email: bob.email, roles: ['editor'], invitedBy: admin.id, allowExisting: true }, null);
    await db('users').where({ id: bob.id }).update({ status: 'disabled' });
    await assert.rejects(users.acceptInvite(late.token, { displayName: 'Bob', password: 'bob is back with a long phrase' }, null), { code: 'invite_invalid' });
    assert.equal((await db('users').where({ id: bob.id }).first('status')).status, 'disabled');
  });

  test('a role change ends an open sign-up link, so an old link cannot hand back a removed role', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const bob = await createUser({ roles: ['admin', 'editor'] });
    // Team → "Send a new sign-up link" copies the roles the person holds now.
    const inv = await users.createInvite({ email: bob.email, roles: ['admin', 'editor'], invitedBy: admin.id, allowExisting: true }, null);
    await users.setUserRoles(bob.id, ['viewer'], null);
    assert.deepEqual((await users.getUser(bob.id)).roles, ['viewer']);
    await agent().get(`/invite/${inv.token}`).expect(410);
    assert.equal((await acceptForm(agent(), inv.token)).status, 410);
    assert.deepEqual((await users.getUser(bob.id)).roles, ['viewer'], 'roles unchanged');
    assert.equal((await auditRows('user.invite_withdraw', bob.id))[0].reason, 'roles changed');

    // A link sent after the change carries the new roles and works.
    const fresh = await users.createInvite({ email: bob.email, roles: ['viewer'], invitedBy: admin.id, allowExisting: true }, null);
    assert.equal((await acceptForm(agent(), fresh.token)).status, 303);
    assert.deepEqual((await users.getUser(bob.id)).roles, ['viewer']);

    // Saving the same roles again changes nothing, so it leaves an open link alone.
    const kept = await users.createInvite({ email: bob.email, roles: ['viewer'], invitedBy: admin.id, allowExisting: true }, null);
    await users.setUserRoles(bob.id, ['viewer'], null);
    await agent().get(`/invite/${kept.token}`).expect(200);
  });

  test('a withdrawn invite stops working at once and is audited', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const inv = await invite(`withdrawn-${process.pid}@example.org`, ['viewer'], admin.id);
    assert.equal(await users.withdrawInvite(inv.userId, null), 1);
    await agent().get(`/invite/${inv.token}`).expect(410);
    assert.equal(await users.withdrawInvite(inv.userId, null), 0, 'nothing left to withdraw');
    assert.equal((await auditRows('user.invite_withdraw', inv.userId)).length, 1);
  });

  test('"Have an invite?" accepts the whole link or just the code', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const inv = await invite(`paste-${process.pid}@example.org`, ['field'], admin.id);
    const a = agent();
    const page = await a.get('/invite').expect(200);
    const token = csrfFrom(page.text);
    for (const pasted of [inv.url, ` ${inv.token} `, inv.url.replace(/^https?:\/\//, '')]) {
      const res = await a.post('/invite').type('form').send({ _csrf: token, link: pasted }).expect(303);
      assert.equal(res.headers.location, `/invite/${inv.token}`);
    }
    await a.post('/invite').type('form').send({ _csrf: token, link: 'hello' }).expect(400);
  });

  test('the sign-in page says sign-up is by invite only and links to it', async () => {
    const res = await request.get('/login').expect(200);
    assert.match(res.text, /data-cms-key="auth\.login\.invite_note"/);
    assert.match(res.text, /<a href="\/invite" data-cms-key="auth\.login\.invite_link">/);
  });
});

// Password rules (§15): at least 12 characters, a length cap (bcrypt reads only the
// first 72 bytes), and a bundled list of common passwords, including simple patterns and
// the person's own email name. Tests run bcrypt at cost 4 for speed; production uses 12.
describe('passwords', () => {
  test('common, short and padded passwords are rejected', () => {
    const cases = {
      '123456789012': 'too_common',
      passwordpassword: 'too_common',
      'Password2024!!': 'too_common',
      '1234567football': 'too_common',
      qwertyuiopasdfghjkl: 'too_common',
      aaaaaaaaaaaaaa: 'too_common',
      'abababababab': 'too_common',
      short: 'too_short',
      'elevenchars': 'too_short',
      ['x'.repeat(40) + 'é'.repeat(20)]: 'too_long',
      'a garden of tall coconut palms': null,
      'Tuesday-river-lantern-9': null,
    };
    for (const [pw, expected] of Object.entries(cases)) assert.equal(users.passwordProblem(pw), expected, pw);
    // The person's own email name doesn't count as a password either.
    assert.equal(users.passwordProblem('ruthexample2026', { email: 'ruthexample@example.org' }), 'too_common');
  });

  test('the bundled list has at least 1,000 entries', async () => {
    const { readFile } = await import('node:fs/promises');
    const text = await readFile(new URL('../../src/data/common-passwords.txt', import.meta.url), 'utf8');
    const entries = text.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    assert.ok(entries.length >= 1000, `${entries.length} entries`);
    assert.ok(users.isCommonPassword('Dragon'));
  });

  test('invite acceptance refuses a common password with an editable message', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const inv = await users.createInvite({ email: `weak-${process.pid}@example.org`, roles: ['viewer'], invitedBy: admin.id }, null);
    const a = agent();
    const page = await a.get(`/invite/${inv.token}`).expect(200);
    const post = (pw, confirm = pw, displayName = 'Weak Example') =>
      a.post(`/invite/${inv.token}`).type('form').send({ _csrf: csrfFrom(page.text), displayName, password: pw, passwordConfirm: confirm });
    assert.match((await post('passwordpassword').expect(400)).text, /data-cms-key="auth\.invite\.error_too_common"/);
    assert.match((await post('short one').expect(400)).text, /data-cms-key="auth\.invite\.error_too_short"/);
    assert.match((await post('a garden of tall coconut palms', 'a garden of tall coconut palm').expect(400)).text, /data-cms-key="auth\.invite\.error_mismatch"/);
    assert.match((await post('a garden of tall coconut palms', undefined, '   ').expect(400)).text, /data-cms-key="auth\.invite\.error_name"/);
    assert.equal((await db('users').where({ email: `weak-${process.pid}@example.org` }).first('status')).status, 'invited');
  });

  test('passwords are hashed with bcrypt (cost 12 outside tests)', async () => {
    const hash = await users.hashPassword('a garden of tall coconut palms');
    assert.match(hash, /^\$2[aby]\$04\$/, 'tests use the minimum cost for speed');
    const { BCRYPT_COST } = users;
    assert.equal(BCRYPT_COST, 4);
    // The production constant is chosen by NODE_ENV alone.
    const source = await (await import('node:fs/promises')).readFile(new URL('../../src/services/users.js', import.meta.url), 'utf8');
    assert.match(source, /BCRYPT_COST = config\.isTest \? 4 : 12/);
  });
});

// Ending sessions: ordinary sign-out, "sign out everywhere" (what an admin uses for a
// lost phone), disabling an account and resetting MFA. Each must delete the stored
// session rows, not just the cookie, and must leave other people's sessions alone. The
// last-active-admin guard stops the organisation locking itself out of its own admin.
describe('signing out', () => {
  test('sign out ends the session and is audited', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    await signIn(a, admin);
    const csrfToken = await getCsrfToken(a);
    const res = await a.post('/logout').set('X-CSRF-Token', csrfToken).expect(303);
    assert.equal(res.headers.location, '/login?signed_out=1');
    assert.equal((await a.get('/api/auth/session')).body.user, null);
    assert.equal((await auditRows('auth.logout', admin.id)).length, 1);
    const page = await a.get('/login?signed_out=1').expect(200);
    assert.match(page.text, /data-cms-key="auth\.login\.signed_out"/);
  });

  test('sign out everywhere ends every device; a phone then gets 401', async () => {
    const field = await createUser({ roles: ['field'] });
    const phone = agent();
    const laptop = agent();
    await signIn(phone, field);
    await signIn(laptop, field);
    const other = await createUser({ roles: ['admin'] });
    const otherAgent = agent();
    await signIn(otherAgent, other);

    const ended = await users.signOutEverywhere(field.id, null);
    assert.equal(ended, 2);
    assert.equal((await phone.get('/api/auth/session')).body.user, null);
    await phone.get('/api/admin/anything').expect(401);
    // The phone's next sync (§10.7): 401, which the field app shows as "Sign in to send
    // your saved posts"; the posts stay on the phone, and nothing is accepted.
    const bootstrap = await phone.get('/api/field/bootstrap').set('X-SRCA-Client', 'field').expect(401);
    assert.equal(bootstrap.body.error.code, 'unauthenticated');
    await phone.post('/api/field/reports').set('X-SRCA-Client', 'field').send({ id: randomUUID() }).expect(401);
    assert.equal((await laptop.get('/api/auth/session')).body.user, null);
    assert.equal((await otherAgent.get('/api/auth/session')).body.user.id, other.id, 'other people stay signed in');
    assert.equal((await auditRows('user.sign_out_everywhere', field.id)).length, 1);
  });

  test('a person can sign themselves out everywhere', async () => {
    const editor = await createUser({ roles: ['editor'] });
    const one = agent();
    const two = agent();
    await signIn(one, editor);
    await signIn(two, editor);
    await one.post('/logout').type('form').send({ _csrf: await getCsrfToken(one), everywhere: '1' }).expect(303);
    assert.equal((await two.get('/api/auth/session')).body.user, null);
  });

  test('the field app can sign out with fetch and gets 204', async () => {
    const field = await createUser({ roles: ['field'] });
    const phone = agent();
    await signIn(phone, field);
    await phone.post('/logout').set('X-CSRF-Token', await getCsrfToken(phone)).set('X-SRCA-Client', 'field').expect(204);
    assert.equal((await phone.get('/api/auth/session')).body.user, null);
  });

  test('disabling an account signs it out and stops sign-in', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const viewer = await createUser({ roles: ['viewer'] });
    const a = agent();
    await signIn(a, viewer);
    await users.setUserStatus(viewer.id, 'disabled', { user: { id: admin.id }, ip: '127.0.0.1', id: 'test' });
    assert.equal((await a.get('/api/auth/session')).body.user, null);
    assert.equal((await postLogin(agent(), viewer.email, viewer.password)).status, 401);
    assert.equal((await auditRows('user.disable', viewer.id))[0].actor_user_id, admin.id);
  });

  test('the last active admin cannot be disabled or lose the admin role', async () => {
    // Fresh database state is shared across this file, so make this admin the only one.
    const admins = await db('users as u').join('user_roles as ur', 'ur.user_id', 'u.id').join('roles as r', 'r.id', 'ur.role_id').where('r.key', 'admin').where('u.status', 'active').select('u.id');
    const solo = await createUser({ roles: ['admin'] });
    await db('users').whereIn('id', admins.map((r) => r.id)).update({ status: 'disabled' });
    try {
      await assert.rejects(users.setUserStatus(solo.id, 'disabled', null), { code: 'last_admin' });
      await assert.rejects(users.setUserRoles(solo.id, ['editor'], null), { code: 'last_admin' });
      const second = await createUser({ roles: ['admin'] });
      const updated = await users.setUserRoles(solo.id, ['editor', 'viewer'], { user: { id: second.id }, ip: '127.0.0.1', id: 't' });
      assert.deepEqual(updated.roles, ['editor', 'viewer']);
      const actions = (await auditRows('user.role_revoke', solo.id)).map((r) => r.after.role);
      assert.deepEqual(actions, ['admin']);
    } finally {
      await db('users').whereIn('id', admins.map((r) => r.id)).update({ status: 'active' });
    }
  });

  test('an admin MFA reset forgets the secret and ends sessions', async () => {
    const editor = await createUser({ roles: ['editor'] });
    const a = agent();
    await signIn(a, editor);
    await users.resetMfa(editor.id, null);
    assert.equal((await a.get('/api/auth/session')).body.user, null);
    const row = await db('users').where({ id: editor.id }).first('mfa_enabled', 'mfa_secret_enc');
    assert.deepEqual(row, { mfa_enabled: false, mfa_secret_enc: null });
    assert.equal(await users.remainingRecoveryCodes(editor.id), 0);
    // Next sign-in goes to set-up again.
    assert.equal((await postLogin(agent(), editor.email, editor.password)).headers.location, '/mfa');
  });
});

// The audit log is the record of who did what. The app's database role may only insert
// into it (db/roles.sql), so even a compromised app cannot rewrite history, and any key
// that looks like a credential is masked before it is stored.
describe('audit service', () => {
  test('rows are append-only for the app role, and credential keys are masked', async () => {
    const { audit } = await import('../../src/services/audit.js');
    await audit(null, { action: 'test.audit_masking', entityType: 'user', entityId: 1, after: { password_hash: 'x', nested: { token: 'y', ok: 1 }, list: [1, 2] } });
    const row = await db('audit_log').where({ action: 'test.audit_masking' }).first();
    assert.equal(row.actor_label, 'system');
    assert.deepEqual(row.after, { password_hash: '[redacted]', nested: { token: '[redacted]', ok: 1 }, list: [1, 2] });
    await assert.rejects(db('audit_log').where({ id: row.id }).update({ action: 'x.y' }), /permission denied/);
    await assert.rejects(db('audit_log').where({ id: row.id }).delete(), /permission denied/);
    await assert.rejects(audit(null, { action: 'NotDotted' }), /dotted/);
  });
});

// The bootstrap path: on a new deployment there is no admin to send invites, so the
// command-line script makes the first one. The test runs the real script as a child
// process against this file's database (DB_NAME passed in its environment).
describe('scripts/create-admin.mjs', () => {
  test('prints a one-time invite link that makes an admin', async () => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const { default: config } = await import('../../src/config.js');
    const email = `owner-${process.pid}@example.org`;
    const { stdout } = await promisify(execFile)(process.execPath, ['scripts/create-admin.mjs', '--email', email], {
      cwd: new URL('../..', import.meta.url),
      env: { ...process.env, DB_NAME: config.db.name, NODE_ENV: 'test' },
    });
    const token = /\/invite\/([A-Za-z0-9_-]{43})/.exec(stdout)?.[1];
    assert.ok(token, 'link printed');
    const row = await db('invites').where({ email }).first('invited_by', 'token_hash');
    const user = await db('users').where({ email }).first('id', 'status');
    assert.equal(user.status, 'invited');
    assert.equal(row.invited_by, user.id, 'bootstrap invite names the new admin as inviter');
    const auditRow = await db('audit_log').where({ action: 'user.invite', entity_id: String(user.id) }).first();
    assert.equal(auditRow.actor_label, 'command line (create-admin)');

    const a = agent();
    const page = await a.get(`/invite/${token}`).expect(200);
    await a.post(`/invite/${token}`).type('form').send({ _csrf: csrfFrom(page.text), displayName: 'Owner', password: 'the owner has a long passphrase', passwordConfirm: 'the owner has a long passphrase' }).expect(303);
    const roles = await db('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').where('ur.user_id', user.id).select('r.key', 'ur.granted_by');
    assert.deepEqual(roles, [{ key: 'admin', granted_by: null }]);
  });

  test('refuses a disabled account and says how to proceed', async () => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const { default: config } = await import('../../src/config.js');
    const disabled = await createUser({ roles: ['admin'], status: 'disabled' });
    const run = promisify(execFile)(process.execPath, ['scripts/create-admin.mjs', '--email', disabled.email], {
      cwd: new URL('../..', import.meta.url),
      env: { ...process.env, DB_NAME: config.db.name, NODE_ENV: 'test' },
    });
    await assert.rejects(run, (err) => err.code === 1 && /disabled account/.test(err.stderr) && !/\/invite\//.test(err.stdout));
    assert.equal(await db('invites').where({ email: disabled.email }).first(), undefined, 'no link was made');
  });
});

// /api/auth/session is what the admin pages and the field app poll. A visitor must not
// cause a session row to be written (that would let anyone fill the session table), and
// the answer must never be cached by a browser or proxy.
describe('session API', () => {
  test('signed-out callers get no CSRF token and no session row', async () => {
    const res = await request.get('/api/auth/session').expect(200);
    assert.deepEqual(res.body, { user: null, csrfToken: null });
    assert.equal(res.headers['set-cookie'], undefined);
    assert.equal(res.headers['cache-control'], 'private, no-store');
  });

  test('anonymous public pages without forms create no session', async () => {
    const res = await request.get('/no-such-page').expect(404);
    assert.equal(res.headers['set-cookie'], undefined);
  });

  test('signOut helper works', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    await signIn(a, admin);
    await signOut(a);
    assert.equal((await a.get('/api/auth/session')).body.user, null);
  });
});
