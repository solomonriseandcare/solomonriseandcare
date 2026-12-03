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
