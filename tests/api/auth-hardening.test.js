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

// Set-up: one database for the file. createUser() makes accounts and signIn() walks the
// real pages; signedInCookie() is used where only a session is needed. Client addresses
// are simulated with X-Forwarded-For (the app trusts its proxy hop), so one process can
// play a bot on several networks and the owner at home. The in-memory throttle and the
// rate limiters are reset before every test (beforeEach), and the throttle's clock can
// be moved with setSignInThrottleClock to test lock lengths without waiting. Settings a
// test changes (require_mfa_for_field) are restored with t.after(). Alert emails are
// only logged (EMAIL_MODE=log), so tests count rows in email_log.
//
// The theme throughout: brute-force protection must stop the attacker without letting
// the attacker lock the real owner out (a denial of service on a small team).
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
// Returns the agent too, so a test can check whether that attempt left a session.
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

// Password locks are per account AND client address, so a bot's address is locked and
// the owner's is not. Repeat locks from one address double (15, 30, 60 minutes) and
// reset after a quiet day. MFA re-checks by a signed-in person count against that
// session only: five wrong codes end the session, never lock the account.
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

// If someone stole a password-only field session (require_mfa_for_field off), they
// must not be able to enrol their own code app and so own the account. GET of the
// MFA pages just sends the phone home (a link alone cannot sign it out); a POST ends
// the session, and the person signs in with their password again.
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

  test('GET /mfa and /mfa/recovery send them home still signed in, without a set-up key (a link cannot sign a phone out)', async (t) => {
    const { field, phone } = await passwordOnlyField(t);
    for (const path of ['/mfa', '/mfa/recovery', '/mfa?next=%2Ffield%2F']) {
      const res = await phone.get(path).set('Sec-Fetch-Site', 'cross-site').set('Referer', 'https://evil.example/').expect(303);
      assert.equal(res.headers.location, '/field/', path);
      assert.doesNotMatch(res.text, /mfa-secret/);
      assert.equal(cookieNamed(res, 'srca.sid')?.includes('Expires=Thu, 01 Jan 1970') ?? false, false, `${path} does not clear the cookie`);
      assert.equal((await phone.get('/api/auth/session')).body.user?.id, field.id, `${path} leaves the session signed in`);
    }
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
    const token2 = await getCsrfToken(second);
    await second.post('/mfa/recovery').type('form').send({ _csrf: token2, code: 'AAAA-BBBB-CCCC-DDDD' }).expect(303).expect('Location', '/login');
    assert.equal((await second.get('/api/auth/session')).body.user, null);
  });
});

// The backstop for a bot that spreads guesses over many addresses, staying under each
// per-address lock. After 30 wrong passwords in 24 hours, a sign-in from an address
// the account has never completed a sign-in from is refused before the password is
// checked; known addresses (the owner's home or office) still work, and a completed
// sign-in clears the count. Every active admin gets one alert email per run. Several
// tests insert past failures straight into audit_log, which is where the count is read.
describe('account-wide ceiling on wrong passwords (verification item 7)', () => {
  /** A password-only field account (DECISIONS §38) that has signed in once from `home`. */
  async function fieldAccount(t, home) {
    const before = await getSetting('require_mfa_for_field');
    const admin = { id: (await createUser({ roles: ['admin'] })).id, roles: ['admin'] };
    await setSetting('require_mfa_for_field', false, admin);
    t.after(() => setSetting('require_mfa_for_field', before, admin));
    const field = await createUser({ roles: ['field'], mfa: false });
    assert.equal((await loginFrom(home, field.email, field.password)).res.headers.location, '/field/');
    return field;
  }
  /** Wrong passwords as audit rows (what authenticate writes), `hoursAgo` old (0: now, after any sign-in so far). */
  async function pastFailures(userId, n, hoursAgo = 0) {
    await db('audit_log').insert(
      Array.from({ length: n }, () => ({
        actor_label: 'sign-in attempt',
        action: 'auth.login_failure',
        entity_type: 'user',
        entity_id: String(userId),
        reason: 'wrong password',
        at: db.raw(`now() - make_interval(hours => ?)`, [hoursAgo]),
      })),
    );
  }
  const alerts = (userId) => db('email_log').where({ template_key: 'sign_in_alert', related_type: 'user', related_id: String(userId) });
  const activeAdmins = async () =>
    Number(
      (
        await db('users as u').join('user_roles as ur', 'ur.user_id', 'u.id').join('roles as r', 'r.id', 'ur.role_id').where({ 'u.status': 'active', 'r.key': 'admin' }).countDistinct({ n: 'u.id' }).first()
      ).n,
    );

  test('30 wrong passwords from many addresses: new addresses are refused even with the right password, known ones still sign in, success clears it', async (t) => {
    const field = await fieldAccount(t, '198.51.100.7');
    // A bot spreads 30 guesses over six addresses, five each (under every per-address lock).
    for (let a = 1; a <= 6; a += 1) {
      for (let i = 0; i < 5; i += 1) assert.equal((await loginFrom(`203.0.113.${100 + a}`, field.email, `guess ${a} ${i}`)).res.status, 401);
      await resetRateLimits();
    }
    assert.equal((await users.passwordCeiling(field.id, { ip: '203.0.113.200' })).failures, 30);
    // A new address is refused before the password is checked, right password or not.
    const refused = await loginFrom('203.0.113.200', field.email, field.password);
    assert.equal(refused.res.status, 401);
    assert.equal((await refused.a.get('/api/auth/session')).body.user, null);
    const last = (await auditRows('auth.login_failure', field.id)).at(-1);
    assert.equal(last.reason, users.CEILING_REFUSED_REASON);
    assert.equal((await users.passwordCeiling(field.id, { ip: '203.0.113.200' })).failures, 30, 'refused tries do not add to the count');
    // One account-wide lockout row and one email to each active admin.
    const lockouts = (await auditRows('auth.lockout', field.id)).filter((r) => r.after?.scope === 'account');
    assert.equal(lockouts.length, 1);
    const sent = await alerts(field.id);
    assert.equal(sent.length, await activeAdmins());
    assert.ok(sent.every((e) => e.status === 'logged' && /many wrong passwords/.test(e.subject)));
    // The owner at home (an address this account signed in from) is not affected …
    const home = await loginFrom('198.51.100.7', field.email, field.password);
    assert.equal(home.res.headers.location, '/field/');
    // … and that completed sign-in clears the count: new addresses work again.
    assert.equal((await users.passwordCeiling(field.id, { ip: '203.0.113.201' })).failures, 0);
    assert.equal((await loginFrom('203.0.113.201', field.email, field.password)).res.headers.location, '/field/');
  });

  test('the admin email goes out at most once per account per day', async (t) => {
    const field = await fieldAccount(t, '198.51.100.8');
    await pastFailures(field.id, 29);
    assert.equal((await loginFrom('198.51.100.8', field.email, 'the thirtieth guess')).res.status, 401);
    const first = (await alerts(field.id)).length;
    assert.equal(first, await activeAdmins());
    // More wrong passwords from the known address (still allowed, under its own lock).
    for (let i = 0; i < 3; i += 1) await loginFrom('198.51.100.8', field.email, `more ${i}`);
    assert.equal((await alerts(field.id)).length, first, 'no second email');
    assert.equal((await auditRows('auth.lockout', field.id)).filter((r) => r.after?.scope === 'account').length, 1);
    // Parallel tries that all reach the ceiling still send one alert.
    const other = await fieldAccount(t, '198.51.100.9');
    await pastFailures(other.id, 29);
    await Promise.all(Array.from({ length: 4 }, (_, i) => loginFrom('198.51.100.9', other.email, `parallel ${i}`)));
    assert.equal((await alerts(other.id)).length, await activeAdmins());
  });

  // Release verification (2026-12-02): the alert was decided from the count read before
  // the password check, so a burst in which no try saw the 30th failure, and every
  // refused try after it, sent nothing.
  const accountLockouts = async (userId) => (await auditRows('auth.lockout', userId)).filter((r) => r.after?.scope === 'account');

  test('parallel tries that each read the count before the others wrote still alert once', async (t) => {
    const field = await fieldAccount(t, '198.51.100.10');
    await pastFailures(field.id, 28);
    // Two new addresses at once: both read 28 before either wrote its failure.
    const tries = await Promise.all(['203.0.113.240', '203.0.113.241'].map((ip) => loginFrom(ip, field.email, `parallel guess ${ip}`)));
    assert.deepEqual(tries.map((x) => x.res.status), [401, 401]);
    assert.equal((await users.passwordCeiling(field.id, { ip: '203.0.113.242' })).failures, 30);
    assert.equal((await accountLockouts(field.id)).length, 1, 'the try that wrote the 30th failure counted again and alerted');
    assert.equal((await alerts(field.id)).length, await activeAdmins());
    // A further try from a new address is refused and changes nothing.
    assert.equal((await loginFrom('203.0.113.242', field.email, field.password)).res.status, 401);
    assert.equal((await accountLockouts(field.id)).length, 1);
    assert.equal((await alerts(field.id)).length, await activeAdmins());
  });

  test('a refused try alerts when no wrong password did (a burst nobody saw reach 30)', async (t) => {
    const field = await fieldAccount(t, '198.51.100.11');
    await pastFailures(field.id, 52); // written by tries that each read a count under 29
    assert.equal((await accountLockouts(field.id)).length, 0);
    assert.equal((await loginFrom('203.0.113.243', field.email, 'refused guess')).res.status, 401);
    assert.equal((await auditRows('auth.login_failure', field.id)).at(-1).reason, users.CEILING_REFUSED_REASON);
    const [row] = await accountLockouts(field.id);
    assert.ok(row, 'one account-wide lockout row');
    assert.equal(row.after.adminsEmailed, await activeAdmins());
    assert.equal((await alerts(field.id)).length, await activeAdmins());
    // Parallel refused tries do not alert again.
    await Promise.all(['203.0.113.244', '203.0.113.245', '203.0.113.246'].map((ip) => loginFrom(ip, field.email, 'more')));
    assert.equal((await accountLockouts(field.id)).length, 1);
    assert.equal((await alerts(field.id)).length, await activeAdmins());
  });

  test('after the owner signs in, a new run of 30 wrong passwords the same day is announced again', async (t) => {
    const field = await fieldAccount(t, '198.51.100.12');
    await pastFailures(field.id, 29);
    assert.equal((await loginFrom('198.51.100.12', field.email, 'the thirtieth guess')).res.status, 401);
    assert.equal((await accountLockouts(field.id)).length, 1);
    const admins = await activeAdmins();
    assert.equal((await alerts(field.id)).length, admins);
    // The owner signs in at home, which clears the count …
    assert.equal((await loginFrom('198.51.100.12', field.email, field.password)).res.headers.location, '/field/');
    // … and someone guesses 30 more times within the day.
    await pastFailures(field.id, 30);
    assert.equal((await loginFrom('203.0.113.247', field.email, field.password)).res.status, 401, 'a new address is refused again');
    assert.equal((await accountLockouts(field.id)).length, 2, 'a second lockout row');
    assert.equal((await alerts(field.id)).length, 2 * admins, 'and a second email to each admin');
  });

  test('an alert whose admin emails were all over the hourly cap is sent once the hour has passed', async (t) => {
    const { setEmailCapsForTests, EMAIL_CAPS } = await import('../../src/services/emailCaps.js');
    setEmailCapsForTests(true);
    t.after(() => setEmailCapsForTests(false));
    const field = await fieldAccount(t, '198.51.100.13');
    // Every active admin already had this hour's sign-in alerts (other accounts).
    const { rows: adminEmails } = await db.raw(
      `select distinct u.email::text as email from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where u.status = 'active' and r.key = 'admin'`,
    );
    const capRows = adminEmails.flatMap(({ email }) =>
      Array.from({ length: EMAIL_CAPS.sign_in_alert.perAddress.max }, () => ({ to_email: email, template_key: 'sign_in_alert', subject: 'Sign-in alert', status: 'logged', related_type: 'user', related_id: '0' })),
    );
    const inserted = await db('email_log').insert(capRows).returning('id');
    await pastFailures(field.id, 30);
    assert.equal((await loginFrom('203.0.113.248', field.email, 'refused guess')).res.status, 401);
    let rows = await accountLockouts(field.id);
    assert.equal(rows.length, 1, 'Activity still records the account lockout');
    assert.equal(rows[0].after.adminsEmailed, 0);
    assert.equal(rows[0].after.emailsHeld, true);
    assert.equal((await alerts(field.id)).length, 0, 'nobody emailed: every admin was over the cap');
    const { fieldLabel } = await import('../../src/services/activity-labels.js');
    assert.match(fieldLabel('emailsHeld'), /held back/, 'Activity says so in plain words');
    // Within the hour a held alert is not retried on every try.
    assert.equal((await loginFrom('203.0.113.249', field.email, 'refused guess')).res.status, 401);
    assert.equal((await accountLockouts(field.id)).length, 1);
    // An hour on (a held row written over an hour ago, and the cap's hour over): the next
    // try sends it. An account that never signed in, so the old row is still in this run.
    await db('email_log').whereIn('id', inserted.map((r) => r.id)).del();
    const other = await createUser({ roles: ['field'], mfa: false });
    await pastFailures(other.id, 30, 2);
    await db('audit_log').insert({
      actor_label: 'system',
      action: 'auth.lockout',
      entity_type: 'user',
      entity_id: String(other.id),
      after: { scope: 'account', ceiling: 30, hours: 24, adminsEmailed: 0, emailsHeld: true },
      at: db.raw(`now() - interval '61 minutes'`),
    });
    assert.equal((await loginFrom('203.0.113.250', other.email, 'refused guess')).res.status, 401);
    rows = await accountLockouts(other.id);
    assert.equal(rows.length, 2);
    assert.equal(rows.at(-1).after.adminsEmailed, await activeAdmins());
    assert.equal(rows.at(-1).after.emailsHeld, undefined);
    assert.equal((await alerts(other.id)).length, await activeAdmins());
  });

  test('failures older than 24 hours do not count; under the ceiling nothing is refused', async () => {
    // Never signed in, so only the 24-hour window limits the count.
    const field = await createUser({ roles: ['field'], mfa: false });
    await pastFailures(field.id, 40, 25);
    await pastFailures(field.id, 29, 1);
    assert.equal((await users.passwordCeiling(field.id, { ip: '203.0.113.210' })).failures, 29);
    const { res } = await loginFrom('203.0.113.210', field.email, field.password);
    assert.equal(res.status, 303, 'under the ceiling: the right password is accepted');
    assert.equal(await users.passwordCeiling(field.id, { ip: '203.0.113.210' }).then((c) => c.failures), 0, 'and clears the count');
    assert.equal((await alerts(field.id)).length, 0);
  });

  test('an IPv6 phone is known by its /56 network, as the per-address lock counts it', async (t) => {
    const field = await fieldAccount(t, '2001:db8:5:100::1');
    await pastFailures(field.id, 30);
    // Same /56 (the phone got a new address on the same network): signs in.
    assert.equal((await loginFrom('2001:db8:5:1ff::2', field.email, field.password)).res.headers.location, '/field/');
    await pastFailures(field.id, 30);
    // Another network: refused.
    assert.equal((await loginFrom('2001:db8:6:100::1', field.email, field.password)).res.status, 401);
  });

  test('staff accounts have the same ceiling', async () => {
    const editor = await createUser({ roles: ['editor'] });
    await signIn(agent(), editor);
    await pastFailures(editor.id, 30);
    assert.equal((await loginFrom('203.0.113.220', editor.email, editor.password)).res.status, 401);
    // From an address where the editor completed a sign-in (127.0.0.1 in tests), the password still leads to the code step.
    const { location } = await signIn(agent(), editor);
    assert.equal(location, '/admin/website', 'a Website editor’s start (R23)');
  });
});

// Production renamed the cookie to __Host-srca.sid. The old name is still accepted until
// every session signed in before the deploy has expired, so nobody is signed out by
// the deploy itself; this pins that window to 90 days after the deploy day.
describe('the old session cookie name is carried over for the deploy day plus the longest session', () => {
  test('LEGACY_COOKIE_UNTIL = the __Host- deploy day + 90 days, which covers the 30-day idle limit', async () => {
    const auth = await import('../../src/middleware/auth.js');
    const deployed = Date.parse(`${auth.HOST_PREFIX_DEPLOYED_ON}T00:00:00Z`);
    assert.equal(auth.LEGACY_COOKIE_UNTIL, deployed + auth.FIELD_SESSION_ABSOLUTE_MS);
    assert.equal(auth.FIELD_SESSION_ABSOLUTE_MS, 90 * 24 * 60 * 60 * 1000);
    assert.ok(auth.LEGACY_COOKIE_UNTIL - deployed > auth.FIELD_SESSION_MS);
    assert.equal(new Date(auth.LEGACY_COOKIE_UNTIL).toISOString(), '2027-03-02T00:00:00.000Z');
  });
});

// A rolling session could otherwise last for ever if used daily. signedInAt is stamped
// at sign-in and the session ends after 7 days (staff) or 90 days (field-only)
// however active it is. Tests age signedInAt in the stored session to simulate time.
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

// A visitor's form token is a signed double-submit cookie (srca.csrf), not a session, so
// bots fetching /contact cannot fill the session table. The token must match its own
// cookie, so another visitor's cookie, a missing one or an altered token is refused,
// and a visitor token is never accepted once the person has signed in.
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

// Anything personal must never be stored by a shared cache or the browser's back-forward
// cache: staff JSON, pages carrying a form token, and responses setting the session
// cookie are private, no-store. Plain public pages stay no-cache (revalidated).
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

// Announcing the per-email limit would tell an attacker which addresses are being
// limited; only the per-IP policy is advertised.
describe('per-email limiters send no RateLimit headers (F6)', () => {
  test('an inquiry answer shows the per-IP policy only', async () => {
    const a = agent();
    const page = await a.get('/contact').expect(200);
    const res = await a.post('/inquiries').type('form').send({ _csrf: csrfFrom(page.text), form_mode: 'contact', email: `someone-${process.pid}@example.org`, name: 'x' });
    const policies = String(res.headers['ratelimit-policy'] ?? '');
    assert.match(policies, /q=20; w=3600/, 'the per-IP limit (20 an hour, call 26) is announced');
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
