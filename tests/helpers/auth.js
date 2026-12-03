// Accounts and signed-in agents for API tests. Sign-in goes through the real pages
// (GET /login → POST /login → /mfa), so every test that acts as a role also exercises
// CSRF, session regeneration and MFA the way a browser does.
//
// The server spends each 30 s code once (RFC 6238 §5.2), so any code a test expects
// to be ACCEPTED must come from freshTotp(); totp() is for wrong or unchecked codes.
//
//   import { createTestApp } from '../helpers/app.js';
//   import { createUser, signIn } from '../helpers/auth.js';
//   const { agent } = await createTestApp();
//   const admin = await createUser({ roles: ['admin'] });
//   const a = agent();
//   const { csrfToken } = await signIn(a, admin);
//   await a.post('/api/admin/…').set('X-CSRF-Token', csrfToken).send({ … });
//
// Call createUser only after createTestApp(): it loads src/ modules, which must not be
// imported before the test database is chosen.

import { randomBytes, createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import { generateSecret, generateSync } from 'otplib';

// Makes each generated email unique within the process; the pid and random tag make
// it unique across parallel files too.
let counter = 0;

/**
 * Insert an active account directly.
 * @param {object} [opts]
 * @param {string[]} [opts.roles=['admin']]  any of admin, editor, viewer, field
 * @param {boolean} [opts.mfa=true]          enrolled in MFA (false: they enrol at first sign-in)
 * @param {string} [opts.email]
 * @param {string} [opts.password]
 * @param {string} [opts.displayName]
 * @param {'active'|'disabled'|'invited'} [opts.status='active']
 * @returns {Promise<{id: number, email: string, password: string, displayName: string,
 *   roles: string[], mfaSecret: string|null, recoveryCodes: string[]}>}
 */
export async function createUser({ roles = ['admin'], mfa = true, email, password, displayName, status = 'active' } = {}) {
  const { default: db } = await import('../../src/db.js');
  const users = await import('../../src/services/users.js');
  counter += 1;
  const tag = `${process.pid}-${counter}-${randomBytes(3).toString('hex')}`;
  email ??= `user-${tag}@example.org`;
  password ??= `a long test passphrase ${tag}`;
  displayName ??= `Test ${roles.join('/')} ${counter}`;

  const [{ id }] = await db('users')
    .insert({ email, display_name: displayName, password_hash: await users.hashPassword(password), status })
    .returning('id');
  if (roles.length) {
    const ids = await db('roles').whereIn('key', roles).select('id');
    assert.equal(ids.length, roles.length, `unknown role in ${roles}`);
    await db('user_roles').insert(ids.map((r) => ({ user_id: id, role_id: r.id })));
  }
  let mfaSecret = null;
  if (mfa) {
    mfaSecret = generateSecret();
    await db('users').where({ id }).update({ mfa_enabled: true, mfa_secret_enc: users.encryptSecret(mfaSecret, id) });
  }
  return { id, email, password, displayName, roles, mfaSecret, recoveryCodes: [] };
}

/**
 * The current 6-digit code for a secret.
 * @param {string} secret
 * @param {number} [stepOffset=0] whole 30 s steps from now (e.g. -1 for the previous code)
 */
export function totp(secret, stepOffset = 0) {
  return generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + stepOffset * 30 });
}

// Steps already handed out, per secret. Signing the same person in twice, or a
// re-check right after sign-in, would otherwise reuse a spent step and get a 401.
const lastStepBySecret = new Map();
const STEP_MS = 30_000;

/**
 * A code the server has not seen yet for this secret: the current step, or the next
 * one if the current step was already used. The server accepts up to one step ahead,
 * so a third code within the same 30 s waits for the clock (rare in practice).
 * @param {string} secret
 * @returns {Promise<string>}
 */
export async function freshTotp(secret) {
  for (;;) {
    const now = Math.floor(Date.now() / STEP_MS);
    const step = Math.max(now, (lastStepBySecret.get(secret) ?? -1) + 1);
    if (step <= now + 1) {
      lastStepBySecret.set(secret, step);
      return generateSync({ secret, epoch: step * (STEP_MS / 1000) });
    }
    await new Promise((resolve) => setTimeout(resolve, (now + 1) * STEP_MS - Date.now() + 50));
  }
}

/** The hidden `_csrf` value in a rendered form. */
export function csrfFrom(html) {
  const m = /name="_csrf" value="([^"]+)"/.exec(html);
  assert.ok(m, 'page has a CSRF field');
  return m[1];
}

/** The signed-in agent's CSRF token, for X-CSRF-Token on admin API calls. */
export async function getCsrfToken(agent) {
  const res = await agent.get('/api/auth/session').expect(200);
  assert.ok(res.body.csrfToken, 'signed in, so the session has a CSRF token');
  return res.body.csrfToken;
}

/**
 * Sign in through the real flow. Handles first-time MFA enrolment (reading the key
 * from the set-up page) and records the new secret and recovery codes on `user`.
 * @param {import('supertest').Agent} agent
 * @param {Awaited<ReturnType<typeof createUser>>} user
 * @param {{next?: string}} [opts]
 * @returns {Promise<{location: string, csrfToken: string}>} where sign-in landed
 */
export async function signIn(agent, user, { next } = {}) {
  const page = await agent.get(next ? `/login?next=${encodeURIComponent(next)}` : '/login').expect(200);
  const form = { _csrf: csrfFrom(page.text), email: user.email, password: user.password };
  if (next) form.next = next;
  const login = await agent.post('/login').type('form').send(form);
  assert.equal(login.status, 303, `sign-in accepted (got ${login.status})`);
  let location = login.headers.location;

  // A password that is accepted always leads to /mfa: either the set-up page (first
  // sign-in, no MFA yet) or the code page. The set-up page shows the new secret in
  // #mfa-secret, which the helper reads as a person would read it into an app.
  if (location === '/mfa') {
    const mfaPage = await agent.get('/mfa').expect(200);
    const enrolling = /id="mfa-secret">([^<]+)</.exec(mfaPage.text);
    if (enrolling) {
      user.mfaSecret = enrolling[1].replace(/\s+/g, '');
      const done = await agent.post('/mfa').type('form').send({ _csrf: csrfFrom(mfaPage.text), code: await freshTotp(user.mfaSecret) }).expect(200);
      // The recovery codes are shown once, as a list; they are kept on the user object so
      // a test can sign in with one later.
      user.recoveryCodes = [...done.text.matchAll(/<li><code>([A-Z0-9-]+)<\/code><\/li>/g)].map((m) => m[1]);
      const link = /<a\b[^>]*auth\.recovery_codes\.continue[^>]*>/.exec(done.text)?.[0] ?? '';
      location = /href="([^"]+)"/.exec(link)?.[1]?.replace(/&amp;/g, '&');
    } else {
      assert.ok(user.mfaSecret, 'this account has MFA, so the test user needs its secret');
      const verified = await agent.post('/mfa').type('form').send({ _csrf: csrfFrom(mfaPage.text), code: await freshTotp(user.mfaSecret) });
      assert.equal(verified.status, 303, `MFA code accepted (got ${verified.status})`);
      location = verified.headers.location;
    }
  }
  return { location, csrfToken: await getCsrfToken(agent) };
}

/** Sign out the agent's session. */
export async function signOut(agent) {
  const csrfToken = await getCsrfToken(agent);
  await agent.post('/logout').set('X-CSRF-Token', csrfToken).expect(303);
}

let cookieSeq = 0;
/**
 * A ready-made signed-in session for an active, MFA-enrolled account with these roles,
 * without going through /login. For tests about what a role sees (layouts, sidebars,
 * guards): the cookie still goes through the real session store, loadUser and the
 * role checks, exactly as a browser's would. Sign-in itself is tested with signIn().
 * @param {string[]} roles any of admin, editor, viewer, field
 * @param {{displayName?: string, email?: string}} [opts]
 * @returns {Promise<{id: number, cookie: string}>} cookie is a ready `Cookie` header value
 */
export async function signedInCookie(roles, { displayName, email } = {}) {
  const { default: db } = await import('../../src/db.js');
  const { default: config } = await import('../../src/config.js');
  cookieSeq += 1;
  const tag = `${process.pid}-${cookieSeq}-${randomBytes(3).toString('hex')}`;
  const [{ id }] = await db('users')
    .insert({
      email: email ?? `session-${tag}@example.org`,
      display_name: displayName ?? `Test ${roles.join(' ')} ${cookieSeq}`,
      password_hash: 'not-used-by-these-tests',
      status: 'active',
      mfa_enabled: true,
      mfa_secret_enc: 'not-used-by-these-tests',
    })
    .returning('id');
  const roleIds = await db('roles').whereIn('key', roles).pluck('id');
  assert.equal(roleIds.length, roles.length, `unknown role in ${roles}`);
  if (roleIds.length) await db('user_roles').insert(roleIds.map((roleId) => ({ user_id: id, role_id: roleId })));

  const sid = randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + 60 * 60 * 1000);
  await db('session').insert({
    sid,
    sess: JSON.stringify({
      cookie: { originalMaxAge: 3600000, expires: expires.toISOString(), httpOnly: true, path: '/', sameSite: 'lax' },
      userId: id,
      mfaAt: Date.now(),
    }),
    // session.expire is timestamp without time zone (connect-pg-simple's fixed table):
    // a JS Date would be written in this machine's local time and read back as already
    // expired on a UTC database, so Postgres converts, as the store itself does.
    expire: db.raw('to_timestamp(?)', [Math.floor(expires.getTime() / 1000)]),
  });
  // express-session's cookie format: "s:" + sid + "." + base64 HMAC-SHA256 without padding.
  const sig = createHmac('sha256', config.sessionSecret).update(sid).digest('base64').replace(/=+$/, '');
  return { id, cookie: `srca.sid=${encodeURIComponent(`s:${sid}.${sig}`)}` };
}
