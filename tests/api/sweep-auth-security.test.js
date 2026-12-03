// Regression tests for the overnight sweep of the auth-security area (2026-12-02):
//   - the last-admin rule (DECISIONS §5) holds when two removals run at the same instant:
//     scripts (no request), each admin acting on their own account (Data → Tables allows
//     it), and two admins removing each other (which used to deadlock, 40P01, a 500);
//   - the input cleaner never lets a key that becomes __proto__ once its invisible
//     characters are removed change the prototype of a parsed body or query;
//   - five wrong current passwords on Settings → Change password send the same lockout
//     alerts (owner and every other admin) as five wrong passwords at sign-in (§127, R27).

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import supertest from 'supertest';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom } from '../helpers/auth.js';

const { agent, db } = await createTestApp();
const users = await import('../../src/services/users.js');
const throttle = await import('../../src/services/signInThrottle.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { stripNulFrom, stripNul } = await import('../../src/middleware/input.js');

const reqAs = (userId) => ({ ip: '203.0.113.90', id: `sweep-${randomBytes(3).toString('hex')}`, get: () => undefined, headers: {}, session: null, user: userId ? { id: userId } : null });

const activeAdminIds = () =>
  db('users as u')
    .join('user_roles as ur', 'ur.user_id', 'u.id')
    .join('roles as r', 'r.id', 'ur.role_id')
    .where({ 'r.key': 'admin', 'u.status': 'active' })
    .pluck('u.id');

beforeEach(async () => {
  throttle.resetSignInThrottle();
  await resetRateLimits();
});

// ---------------------------------------------------------------------------------

describe('the last active admin under concurrent removals (§5)', () => {
  let original = [];
  before(async () => {
    original = await activeAdminIds();
  });
  after(async () => {
    await db('users').whereIn('id', original).update({ status: 'active' });
  });

  /** Exactly two active admins, A and B: every other active admin is disabled first. */
  async function twoAdmins() {
    await db('users').whereIn('id', await activeAdminIds()).update({ status: 'disabled' });
    const a = await createUser({ roles: ['admin'] });
    const b = await createUser({ roles: ['admin'] });
    assert.deepEqual((await activeAdminIds()).sort((x, y) => x - y), [a.id, b.id].sort((x, y) => x - y));
    return { a, b };
  }

  const ROUNDS = 5;
  const remove = {
    roles: (userId, req) => users.setUserRoles(userId, ['editor'], req),
    status: (userId, req) => users.setUserStatus(userId, 'disabled', req),
  };
  const actors = {
    'a script (no request)': () => [null, null],
    'each admin on their own account': (a, b) => [reqAs(a.id), reqAs(b.id)],
    'each admin on the other': (a, b) => [reqAs(b.id), reqAs(a.id)],
  };

  for (const [how, op] of Object.entries(remove)) {
    for (const [who, reqs] of Object.entries(actors)) {
      test(`${how}: ${who}: one removal succeeds, the other is refused last_admin, one admin is left`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          const { a, b } = await twoAdmins();
          const [reqA, reqB] = reqs(a, b);
          const results = await Promise.allSettled([op(a.id, reqA), op(b.id, reqB)]);
          const refused = results.filter((r) => r.status === 'rejected');
          assert.equal(refused.length, 1, `round ${round + 1}: exactly one refused (got ${refused.map((r) => r.reason?.code).join(', ') || 'none'})`);
          assert.equal(refused[0].reason.code, 'last_admin', `round ${round + 1}: refused as last_admin, not ${refused[0].reason.code}`);
          assert.equal((await activeAdminIds()).length, 1, `round ${round + 1}: one active admin is left`);
        }
      });
    }
  }
});

// ---------------------------------------------------------------------------------

describe('the input cleaner and __proto__ keys', () => {
  test('a body key that becomes __proto__ stays an own data property; the prototype is untouched', () => {
    const b = stripNulFrom(JSON.parse('{"__proto__\\u200b":{"x":1},"a":2}'));
    assert.equal(Object.getPrototypeOf(b), Object.prototype);
    assert.equal(b.x, undefined);
    assert.deepEqual(Object.keys(b).sort(), ['__proto__', 'a']);
    assert.deepEqual(Object.getOwnPropertyDescriptor(b, '__proto__').value, { x: 1 });
    assert.equal(Object.prototype.x, undefined, 'Object.prototype is not polluted');
  });

  test('nested objects and a null value are handled the same way', () => {
    const nested = stripNulFrom(JSON.parse('{"inner":{"__proto__\\u0000":{"isAdmin":true}}}'));
    assert.equal(Object.getPrototypeOf(nested.inner), Object.prototype);
    assert.equal(nested.inner.isAdmin, undefined);
    const nulled = stripNulFrom(JSON.parse('{"__proto__\\u0000":null}'));
    assert.equal(Object.getPrototypeOf(nulled), Object.prototype);
    assert.equal(typeof nulled.hasOwnProperty, 'function');
  });

  test('ordinary cleaning is unchanged', () => {
    assert.deepEqual(stripNulFrom(JSON.parse('{"na\\u200bme":"Jo\\u0000e"}')), { name: 'Joe' });
  });

  test('a query string key that becomes __proto__ does not give req.query a prototype', () => {
    const req = { url: '/x?__proto__%E2%80%8B=a&__proto__%E2%80%8B=b', body: undefined, query: { ['__proto__​']: ['a', 'b'] } };
    stripNul(req, {}, () => {});
    assert.equal(Object.getPrototypeOf(req.query), Object.prototype);
    assert.equal(req.query.length, undefined);
    assert.equal(req.query[0], undefined);
    assert.deepEqual(Object.getOwnPropertyDescriptor(req.query, '__proto__').value, ['a', 'b']);
  });

  test('through express.json and stripNul, as src/app.js runs them', async () => {
    const app = express();
    app.use(express.json(), stripNul);
    app.post('/', (req, res) => res.json({ plain: Object.getPrototypeOf(req.body) === Object.prototype, x: req.body.x ?? null, keys: Object.keys(req.body) }));
    const res = await supertest(app).post('/').set('Content-Type', 'application/json').send('{"__proto__\\u200b":{"x":1}}').expect(200);
    assert.deepEqual(res.body, { plain: true, x: null, keys: ['__proto__'] });
  });
});

// ---------------------------------------------------------------------------------

describe('Change password lockout alerts (§127, R27)', () => {
  test('five wrong current passwords: the owner and every other active admin are emailed, as at sign-in', async () => {
    const other = await createUser({ roles: ['admin'], displayName: 'Ada Other' });
    const owner = await createUser({ roles: ['editor'], displayName: 'Cam Change' });
    const a = agent();
    await signIn(a, owner);
    const page = await a.get('/admin/settings/account/password').expect(200);
    const statuses = [];
    for (let i = 0; i < throttle.MAX_FAILURES; i += 1) {
      const res = await a.post('/admin/settings/account/password').type('form').send({ _csrf: csrfFrom(page.text), current: `wrong ${i}`, password: 'x', passwordConfirm: 'x' });
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [...Array(throttle.MAX_FAILURES - 1).fill(400), 423], 'the answers are unchanged');
    const [lockout] = await db('audit_log').where({ action: 'auth.lockout', entity_id: String(owner.id) });
    assert.equal(lockout.after.scope, 'address');

    await users.settleSignInAlerts();
    const sent = await db('email_log').where({ related_type: 'user', related_id: String(owner.id) }).select('template_key', 'to_email');
    const toOwner = sent.filter((s) => s.template_key === 'lockout_alert');
    assert.deepEqual(toOwner.map((s) => s.to_email), [owner.email]);
    const toAdmins = sent.filter((s) => s.template_key === 'lockout_alert_admin').map((s) => s.to_email);
    assert.ok(toAdmins.includes(other.email), 'the other admin is told');
    assert.ok(!toAdmins.includes(owner.email), 'the owner is not told twice');
  });
});
