// Auth and session hardening from the pre-grading security sweep (2026-12-01):
//
//   AUTH-2 / SB-1   a stranger cannot lock a staff member out: wrong passwords lock the
//                   account per client address, with doubling locks; signed-in MFA
//                   re-checks are counted per session, never against the account
//   AUTH-4 / SB-2   an anonymous GET of a page with a form stores no session row: the
//                   form's token is a signed double-submit cookie (csrf.js)
//   AUTH-5          a password-only field session cannot set up a code app: it is ended
//                   and the person signs in with their password again
//   AUTH-H2         sessions have an absolute lifetime (7 days staff, 90 field-only)
//   ACC-3 / ACC-4   staff JSON, and any page with a form or a cookie, is private, no-store
//   F6              per-email limiters send no RateLimit headers
//
// The open redirect (AUTH-1) is covered in auth.test.js beside the other next= cases,
// the event-loop check (AUTH-3) in password-hashing.test.js, and the __Host- cookie
// names in production.test.js (they only apply with NODE_ENV=production).

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, signedInCookie, freshTotp, totp, csrfFrom, getCsrfToken } from '../helpers/auth.js';

const { request, agent, db } = await createTestApp();
const users = await import('../../src/services/users.js');
const throttle = await import('../../src/services/signInThrottle.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { setSetting, getSetting } = await import('../../src/services/settings.js');
const { signRenderTime } = await import('../../src/services/spam.js');

beforeEach(() => {
  throttle.resetSignInThrottle();
  return resetRateLimits();
});

const auditRows = (action, entityId) => db('audit_log').where({ action, entity_id: String(entityId) }).orderBy('id');
const sessionRows = async () => Number((await db('session').count({ n: '*' }).first()).n);
const cookieNamed = (res, name) => (res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`));
const wrongCode = (secret) => String((Number(totp(secret)) + 500000) % 1000000).padStart(6, '0');

/** A sign-in attempt from one client address, through the real form. */
async function loginFrom(ip, email, password, a = agent()) {
  const page = await a.get('/login').set('X-Forwarded-For', ip).expect(200);
  const res = await a.post('/login').set('X-Forwarded-For', ip).type('form').send({ _csrf: csrfFrom(page.text), email, password });
  return { a, res };
}

/** Age the MFA check of every stored session of this user. */
async function staleMfa(userId) {
  await db.raw(`update "session" set sess = jsonb_set(sess::jsonb, '{mfaAt}', to_jsonb(?::bigint))::json where sess ->> 'userId' = ?`, [
    Date.now() - 16 * 60 * 1000,
    String(userId),
  ]);
}

describe('lockout: a stranger cannot lock a staff member out (AUTH-2 / SB-1)', () => {
  test('wrong passwords from other addresses never refuse the owner’s right password', async () => {
    const admin = await createUser({ roles: ['admin'] });
    // A bot spends five tries from each of three addresses: each address is locked …
    for (const ip of ['203.0.113.21', '203.0.113.22', '203.0.113.23']) {
      for (let i = 0; i < 5; i += 1) assert.equal((await loginFrom(ip, admin.email, `bot guess ${ip} ${i}`)).res.status, 401);
      assert.equal((await loginFrom(ip, admin.email, admin.password)).res.status, 401, `${ip} is locked, right password or not`);
    }
    assert.equal((await auditRows('auth.lockout', admin.id)).length, 3);
    // … but the account is not, and the owner on their own connection signs in fully.
    assert.equal(await users.isLocked(admin.id), false);
    const { location } = await signIn(agent(), admin);
    assert.equal(location, '/admin');
  });

  test('locks from the same address double: 15, 30, then 60 minutes', async () => {
    const editor = await createUser({ roles: ['editor'] });
    const key = throttle.passwordKey(editor.id, { ip: '203.0.113.30' });
    let clock = Date.now();
    throttle.setSignInThrottleClock(() => clock);
    const minutesLocked = () => Math.round((throttle.lockedUntil(key) - clock) / 60000);
    for (const expected of [15, 30, 60]) {
      for (let i = 0; i < 5; i += 1) await loginFrom('203.0.113.30', editor.email, `wrong ${expected} ${i}`);
      assert.equal(minutesLocked(), expected);
      clock += expected * 60 * 1000 + 1000; // the lock runs out
      await resetRateLimits(); // (the per-IP limiters keep real time)
    }
    // A day without a new lock forgets the escalation.
    clock += 25 * 60 * 60 * 1000;
    await resetRateLimits();
    for (let i = 0; i < 5; i += 1) await loginFrom('203.0.113.30', editor.email, `wrong again ${i}`);
    assert.equal(minutesLocked(), 15);
  });

  test('a completed sign-in from an address clears that address’s run', async () => {
    const editor = await createUser({ roles: ['editor'] });
    for (let i = 0; i < 4; i += 1) await loginFrom('127.0.0.1', editor.email, `typo ${i}`);
    await signIn(agent(), editor);
    for (let i = 0; i < 4; i += 1) await loginFrom('127.0.0.1', editor.email, `typo again ${i}`);
    assert.equal(throttle.lockedUntil(throttle.passwordKey(editor.id, { ip: '127.0.0.1' })), null, 'four new typos do not lock');
  });

  test('a signed-in admin can still pass the MFA re-check while strangers fail sign-ins and the account is code-locked', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    await signIn(a, admin);
    for (let i = 0; i < 5; i += 1) await loginFrom('203.0.113.40', admin.email, `stranger ${i}`);
    // Even the account-wide lock (wrong codes after the right password) does not stop it.
    await db('users').where({ id: admin.id }).update({ failed_logins: 5, locked_until: db.raw("now() + interval '15 minutes'") });
    await staleMfa(admin.id);
    const page = await a.get('/mfa?next=%2Fadmin%2Fcrm%2Fexport').expect(200);
    assert.match(page.text, /data-cms-key="auth\.mfa\.recheck_intro"/);
    const res = await a.post('/mfa').type('form').send({ _csrf: csrfFrom(page.text), code: await freshTotp(admin.mfaSecret), next: '/admin/crm/export' }).expect(303);
    assert.equal(res.headers.location, '/admin/crm/export');
  });

  test('five wrong re-check codes end that session (and only that session)', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    const other = agent();
    await signIn(a, admin);
    await signIn(other, admin);
    await staleMfa(admin.id);
    const page = await a.get('/mfa').expect(200);
    const token = csrfFrom(page.text);
    for (let i = 0; i < 4; i += 1) await a.post('/mfa').type('form').send({ _csrf: token, code: wrongCode(admin.mfaSecret) }).expect(401);
    const fifth = await a.post('/mfa').type('form').send({ _csrf: token, code: wrongCode(admin.mfaSecret) }).expect(303);
    assert.equal(fifth.headers.location, '/login');
    assert.equal((await a.get('/api/auth/session')).body.user, null, 'that session was ended');
    assert.equal((await other.get('/api/auth/session')).body.user?.id, admin.id, 'other sessions stay signed in');
    assert.equal(await users.isLocked(admin.id), false, 'the account is not locked by re-check failures');
    const lockouts = await auditRows('auth.lockout', admin.id);
    assert.equal(lockouts.length, 1);
    assert.equal(lockouts[0].after.scope, 'session');
    // Recovery codes in a re-check count the same way.
    const page2 = await other.get('/mfa/recovery').expect(200);
    for (let i = 0; i < 5; i += 1) {
      await other.post('/mfa/recovery').type('form').send({ _csrf: csrfFrom(page2.text), code: `WRNG-CODE-AAAA-${String(i).padStart(4, '2')}` });
    }
    assert.equal((await other.get('/api/auth/session')).body.user, null);
  });

  test('parallel re-check guesses cannot get more than five codes checked', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    await signIn(a, admin);
    await staleMfa(admin.id);
    const page = await a.get('/mfa').expect(200);
    const token = csrfFrom(page.text);
    await Promise.all(Array.from({ length: 9 }, () => a.post('/mfa').type('form').send({ _csrf: token, code: wrongCode(admin.mfaSecret) })));
    const checked = (await auditRows('auth.login_failure', admin.id)).filter((r) => r.reason === 'wrong sign-in code (re-check)');
    assert.equal(checked.length, 5);
  });
});

describe('a password-only field session cannot set up a code app (AUTH-5)', () => {
  async function passwordOnlyField(t) {
    const before = await getSetting('require_mfa_for_field');
    const admin = { id: (await createUser({ roles: ['admin'] })).id, roles: ['admin'] };
    await setSetting('require_mfa_for_field', false, admin);
    t.after(() => setSetting('require_mfa_for_field', before, admin));
    const field = await createUser({ roles: ['field'], mfa: false });
    const { a: phone, res } = await loginFrom('127.0.0.1', field.email, field.password);
    assert.equal(res.headers.location, '/field/');
    return { field, phone };
  }

  test('GET /mfa ends the session instead of showing a set-up key', async (t) => {
    const { field, phone } = await passwordOnlyField(t);
    const res = await phone.get('/mfa').expect(303);
    assert.equal(res.headers.location, '/login');
    assert.doesNotMatch(res.text, /mfa-secret/);
    assert.equal((await phone.get('/api/auth/session')).body.user, null);
    assert.equal((await db('users').where({ id: field.id }).first('mfa_enabled')).mfa_enabled, false);
  });

  test('POST /mfa and the recovery page do the same', async (t) => {
    const { field, phone } = await passwordOnlyField(t);
    const token = await getCsrfToken(phone);
    const res = await phone.post('/mfa').type('form').send({ _csrf: token, code: '123456' }).expect(303);
    assert.equal(res.headers.location, '/login');
    assert.equal((await phone.get('/api/auth/session')).body.user, null);
    assert.equal((await db('users').where({ id: field.id }).first('mfa_enabled')).mfa_enabled, false);

    const { phone: second } = await passwordOnlyField(t);
    await second.get('/mfa/recovery').expect(303).expect('Location', '/login');
    assert.equal((await second.get('/api/auth/session')).body.user, null);
  });
});

describe('absolute session lifetime (AUTH-H2)', () => {
  const ageSignIn = (userId, ms) =>
    db.raw(`update "session" set sess = jsonb_set(sess::jsonb, '{signedInAt}', to_jsonb(?::bigint))::json where sess ->> 'userId' = ?`, [Date.now() - ms, String(userId)]);
  const DAY = 24 * 60 * 60 * 1000;

  test('sign-in stamps the session; a staff session ends after 7 days however often it is used', async () => {
    const editor = await createUser({ roles: ['editor'] });
    const a = agent();
    await signIn(a, editor);
    const row = await db('session').whereRaw("sess ->> 'userId' = ?", [String(editor.id)]).first('sess');
    assert.ok(Date.now() - row.sess.signedInAt < 60 * 1000, 'signedInAt stored at sign-in');
    await ageSignIn(editor.id, 6 * DAY);
    assert.equal((await a.get('/api/auth/session')).body.user?.id, editor.id, 'still signed in at 6 days');
    await ageSignIn(editor.id, 7 * DAY + 60 * 1000);
    assert.equal((await a.get('/api/auth/session')).body.user, null, 'ended after 7 days');
    await a.get('/admin').expect(303);
  });

  test('a field-only session lasts up to 90 days', async () => {
    const field = await createUser({ roles: ['field'] });
    const phone = agent();
    await signIn(phone, field);
    await ageSignIn(field.id, 89 * DAY);
    assert.equal((await phone.get('/api/auth/session')).body.user?.id, field.id);
    await ageSignIn(field.id, 91 * DAY);
    assert.equal((await phone.get('/api/auth/session')).body.user, null);
  });

  test('a session from before the rule is stamped on its next request, not ended', async () => {
    const { id, cookie } = await signedInCookie(['editor']);
    const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
    assert.equal(res.body.user.id, id);
    const row = await db('session').whereRaw("sess ->> 'userId' = ?", [String(id)]).first('sess');
    assert.ok(Date.now() - row.sess.signedInAt < 60 * 1000);
  });
});

describe('anonymous form pages store no session row (AUTH-4 / SB-2)', () => {
  const FORM_PAGES = ['/login', '/invite', '/contact', '/get-involved', '/get-involved/donate'];

  test('cookieless GETs of every page with a form insert nothing into the session table', async () => {
    const before = await sessionRows();
    for (const path of FORM_PAGES) {
      for (let i = 0; i < 5; i += 1) {
        const res = await request.get(path).expect(200);
        assert.ok(csrfFrom(res.text), `${path} still prints a form token`);
        assert.equal(cookieNamed(res, 'srca.sid'), undefined, `${path}: no session cookie`);
        assert.ok(cookieNamed(res, 'srca.csrf'), `${path}: the visitor token cookie`);
      }
    }
    assert.equal(await sessionRows(), before, 'no row was inserted');
  });

  test('the visitor cookie is HttpOnly, SameSite=Lax, 24 hours, and reused while it lasts', async () => {
    const a = agent();
    const first = await a.get('/contact').expect(200);
    const cookie = cookieNamed(first, 'srca.csrf');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    assert.match(cookie, /Path=\//);
    const hours = Math.round((Date.parse(/Expires=([^;]+)/i.exec(cookie)[1]) - Date.now()) / 3_600_000);
    assert.equal(hours, 24, 'a form left open overnight still sends');
    const second = await a.get('/login').expect(200);
    assert.equal(cookieNamed(second, 'srca.csrf').split(';')[0], cookie.split(';')[0], 'same value, renewed');
    assert.equal(csrfFrom(second.text), csrfFrom(first.text));
  });

  test('a form works with its cookie (no JavaScript needed), and not without it or with someone else’s', async () => {
    const a = agent();
    const page = await a.get('/login').expect(200);
    const token = csrfFrom(page.text);
    const sent = { _csrf: token, email: `nobody-${process.pid}@example.org`, password: 'not a real password at all' };
    await a.post('/login').type('form').send(sent).expect(401); // past CSRF: a wrong password

    await request.post('/login').type('form').send(sent).expect(403); // no cookie
    const other = agent();
    await other.get('/login').expect(200);
    await other.post('/login').type('form').send(sent).expect(403); // another visitor's cookie
    await a.post('/login').type('form').send({ ...sent, _csrf: `${token}x` }).expect(403);
    await a.post('/login').type('form').send({ ...sent, _csrf: undefined }).expect(403);
  });

  test('a public form sent back with errors stores its answers only then, in a new session', async () => {
    const a = agent();
    const page = await a.get('/contact').expect(200);
    const before = await sessionRows();
    const res = await a
      .post('/inquiries')
      .type('form')
      .send({ _csrf: csrfFrom(page.text), form_mode: 'contact', type: 'general', name: 'A Visitor', email: 'not-an-email', message: 'Hello there', consent: '1', source_page: '/contact', form_ts: signRenderTime(Date.now() - 5000), website: '' });
    assert.equal(res.status, 303);
    assert.match(res.headers.location, /^\/contact#inquiry-errors$/);
    assert.ok(cookieNamed(res, 'srca.sid'), 'the POST that keeps answers starts the session');
    assert.equal(await sessionRows(), before + 1);
    const back = await a.get('/contact').expect(200);
    assert.match(back.text, /value="A Visitor"/, 'the answers come back');
    // The form on that page still sends.
    const again = await a.post('/inquiries').type('form').send({ _csrf: csrfFrom(back.text), form_mode: 'contact', name: 'x' });
    assert.notEqual(again.status, 403);
  });

  test('a visitor token is never accepted from a signed-in session', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    const visitorPage = await a.get('/contact').expect(200);
    const visitorToken = csrfFrom(visitorPage.text);
    await signIn(a, admin);
    await a.post('/api/admin/anything').set('X-CSRF-Token', visitorToken).send({}).expect(403);
    await a.post('/api/admin/anything').set('X-CSRF-Token', await getCsrfToken(a)).send({}).expect(404);
  });
});

describe('cache policy (ACC-3, ACC-4)', () => {
  test('staff JSON under /api/admin is private, no-store', async () => {
    const { cookie } = await signedInCookie(['admin']);
    const res = await request.get('/api/admin/content').set('Cookie', cookie).expect(200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    const refused = await request.get('/api/admin/content').expect(401);
    assert.equal(refused.headers['cache-control'], 'private, no-store');
  });

  test('a page that prints a form token is private, no-store; a page without one stays no-cache', async () => {
    for (const path of ['/contact', '/get-involved', '/login']) {
      const res = await request.get(path).expect(200);
      assert.equal(res.headers['cache-control'], 'private, no-store', path);
    }
    const plain = await request.get('/about').expect(200);
    assert.equal(plain.headers['cache-control'], 'no-cache');
    assert.equal(plain.headers['set-cookie'], undefined);
  });

  test('any response that sets the session cookie is private', async () => {
    const { cookie } = await signedInCookie(['editor']);
    const page = await request.get('/about').set('Cookie', cookie).expect(200);
    assert.ok(page.headers['set-cookie']?.some((c) => c.startsWith('srca.sid=')), 'rolling session cookie');
    assert.match(page.headers['cache-control'], /^private\b/);
    const api = await request.get('/api/public/results').set('Cookie', cookie);
    if (api.headers['set-cookie']) assert.doesNotMatch(api.headers['cache-control'] ?? '', /\bpublic\b/);
  });

  test('the field app’s bootstrap keeps its revalidating private, no-cache', async () => {
    const { cookie } = await signedInCookie(['field']);
    const res = await request.get('/api/field/bootstrap').set('Cookie', cookie).set('X-SRCA-Client', 'field').expect(200);
    assert.equal(res.headers['cache-control'], 'private, no-cache');
  });
});

describe('per-email limiters send no RateLimit headers (F6)', () => {
  test('an inquiry answer shows the per-IP policy only', async () => {
    const a = agent();
    const page = await a.get('/contact').expect(200);
    const res = await a.post('/inquiries').type('form').send({ _csrf: csrfFrom(page.text), form_mode: 'contact', email: `someone-${process.pid}@example.org`, name: 'x' });
    const policies = String(res.headers['ratelimit-policy'] ?? '');
    assert.match(policies, /q=5; w=3600/, 'the per-IP limit (5 an hour) is announced');
    assert.doesNotMatch(policies, /q=3; w=3600/, 'the per-email limit (3 an hour) is not');
  });
});

// Not an auth finding: found while checking that sign-in still lands field workers in
// their app. The bare /field redirect added in the same hardening pass also matched
// "/field/" (Express routing is not strict) and redirected it to itself.
describe('the field app address', () => {
  test('/field goes to /field/ (keeping the query), and /field/ is the app itself', async () => {
    await request.get('/field').expect(301).expect('Location', '/field/');
    await request.get('/field?next=1').expect(301).expect('Location', '/field/?next=1');
    const app = await request.get('/field/').expect(200);
    assert.match(app.headers['content-type'], /text\/html/);
  });
});
