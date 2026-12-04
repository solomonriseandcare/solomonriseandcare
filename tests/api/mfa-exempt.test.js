// MFA_EXEMPT_EMAILS (DECISIONS §166): the judges' demo login. A staff account whose
// email is on the list signs in, accepts its invite and passes requireRecentMfa with its
// password alone. Every other staff account still needs a code, and an account that has
// set up a code app keeps being asked even if its email is listed.
//
// The list is read once by src/config.js, so this file gets its own app with the env set.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser, csrfFrom } from '../helpers/auth.js';

const EXEMPT = `judges-${process.pid}@example.org`;
const EXEMPT_INVITED = `judges-invite-${process.pid}@example.org`;
const EXEMPT_ENROLLED = `judges-enrolled-${process.pid}@example.org`;

const { agent } = await createTestApp({
  env: { MFA_EXEMPT_EMAILS: ` ${EXEMPT.toUpperCase()} , ${EXEMPT_INVITED},${EXEMPT_ENROLLED} ` },
});
const users = await import('../../src/services/users.js');
const { default: config } = await import('../../src/config.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { resetSignInThrottle } = await import('../../src/services/signInThrottle.js');
const { requireRecentMfa } = await import('../../src/middleware/auth.js');

beforeEach(() => {
  resetSignInThrottle();
  return resetRateLimits();
});

async function postLogin(a, email, password) {
  const page = await a.get('/login').expect(200);
  return a.post('/login').type('form').send({ _csrf: csrfFrom(page.text), email, password });
}

test('the list is trimmed and lower-cased', () => {
  assert.deepEqual([...config.mfaExemptEmails], [EXEMPT, EXEMPT_INVITED, EXEMPT_ENROLLED]);
});

test('a listed admin signs in with the password alone and can use the admin', async () => {
  const judge = await createUser({ roles: ['admin'], mfa: false, email: EXEMPT });
  const a = agent();
  const res = await postLogin(a, judge.email.toUpperCase(), judge.password);
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, '/admin');
  assert.equal((await a.get('/api/auth/session')).body.user.id, judge.id);
  await a.get('/admin').expect(200);
  // A page behind requireRecentMfa(15) opens without a code (no 303 to /mfa).
  const roles = await a.get(`/admin/team/${judge.id}/roles`);
  assert.notEqual(roles.status, 303, `went to ${roles.headers.location}`);
  assert.equal(roles.status, 200);
  assert.equal(await users.mfaRequired(judge), false);
});

test('an unlisted admin still needs a code', async () => {
  const other = await createUser({ roles: ['admin'], mfa: false });
  const res = await postLogin(agent(), other.email, other.password);
  assert.equal(res.headers.location, '/mfa');
  assert.equal(users.isMfaExempt(other), false);
});

test('a listed account that has set up a code app keeps being asked', async () => {
  const enrolled = await createUser({ roles: ['admin'], mfa: true, email: EXEMPT_ENROLLED });
  const res = await postLogin(agent(), enrolled.email, enrolled.password);
  assert.equal(res.headers.location, '/mfa');
  assert.equal(users.isMfaExempt({ ...enrolled, mfaEnabled: true }), false);
});

test('accepting an invite for a listed email signs straight in, no code set-up', async () => {
  const admin = await createUser({ roles: ['admin'] });
  const inv = await users.createInvite({ email: EXEMPT_INVITED, roles: ['admin'], invitedBy: admin.id }, null);
  const a = agent();
  const page = await a.get(`/invite/${inv.token}`).expect(200);
  const accepted = await a
    .post(`/invite/${inv.token}`)
    .type('form')
    .send({ _csrf: csrfFrom(page.text), displayName: 'Judges', password: 'a garden of tall coconut palms', passwordConfirm: 'a garden of tall coconut palms' })
    .expect(303);
  assert.notEqual(accepted.headers.location, '/mfa');
  const me = (await a.get('/api/auth/session')).body.user;
  assert.equal(me.email, EXEMPT_INVITED);
  assert.deepEqual(me.roles, ['admin']);
});

test('requireRecentMfa lets only a listed, unenrolled account through without a code', () => {
  const run = (user) => {
    let passed = false;
    const res = { status: () => res, json: () => res, redirect: () => res };
    requireRecentMfa(15)({ user, session: {}, originalUrl: '/admin/x', get: () => undefined, accepts: () => 'html', path: '/admin/x' }, res, () => {
      passed = true;
    });
    return passed;
  };
  assert.equal(run({ id: 1, email: EXEMPT, roles: ['admin'], mfaEnabled: false }), true);
  assert.equal(run({ id: 1, email: EXEMPT, roles: ['admin'], mfaEnabled: true }), false);
  assert.equal(run({ id: 2, email: 'someone@example.org', roles: ['admin'], mfaEnabled: false }), false);
});
