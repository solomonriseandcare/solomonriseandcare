// The P1 background jobs (§12): "Expire invites" (hourly) and the 180-day email_log
// prune (weekly). Each is run twice through the real job runner to prove a rerun after
// a restart, or a second instance, changes nothing more.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp();
const { loadJobs, runJobNow, listJobs } = await import('../../src/jobs.js');
const users = await import('../../src/services/users.js');
const { createUser } = await import('../helpers/auth.js');

before(async () => {
  await loadJobs();
});

test('both jobs are registered with the §12 schedules', () => {
  const byName = Object.fromEntries(listJobs().map((j) => [j.name, j.schedule]));
  assert.deepEqual(byName['invites.expire'], { every: 'hour', minute: 0 });
  assert.deepEqual(byName['email_log.prune'], { every: 'week', day: 'sun', at: '04:00', tz: 'UTC' });
});

describe('invites.expire', () => {
  /** Move an invite into the past while keeping its lifetime, as if it had simply run out. */
  async function ageInvite(inviteId, days) {
    await db('invites').where('id', inviteId).update({
      created_at: db.raw('created_at - make_interval(days => ?)', [days]),
      expires_at: db.raw('expires_at - make_interval(days => ?)', [days]),
    });
  }

  const expiryRows = (userId) =>
    db('audit_log').where({ action: 'user.invite_expire', entity_type: 'user', entity_id: String(userId) }).orderBy('id');

  test('records each link that ran out unused once, and leaves open, used and withdrawn links alone', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const req = { user: { id: admin.id } };

    const lapsed = await users.createInvite({ email: 'lapsed@example.org', roles: ['viewer'], invitedBy: admin.id }, req);
    await ageInvite(lapsed.inviteId, 8);

    const open = await users.createInvite({ email: 'open@example.org', roles: ['viewer'], invitedBy: admin.id }, req);

    const withdrawn = await users.createInvite({ email: 'withdrawn@example.org', roles: ['viewer'], invitedBy: admin.id }, req);
    await users.withdrawInvite(withdrawn.userId, req);
    await ageInvite(withdrawn.inviteId, 8);

    const used = await users.createInvite({ email: 'used@example.org', roles: ['viewer'], invitedBy: admin.id }, req);
    await users.acceptInvite(used.token, { displayName: 'Used Link', password: 'a long unusual passphrase 42' }, req);
    await ageInvite(used.inviteId, 8);

    const first = await runJobNow('invites.expire');
    assert.equal(first.ran, true);
    assert.equal(first.result.expired, 1);

    const rows = await expiryRows(lapsed.userId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actor_label, 'system');
    assert.equal(Number(rows[0].after.inviteId), lapsed.inviteId);
    for (const other of [open, withdrawn, used]) assert.equal((await expiryRows(other.userId)).length, 0);

    // The link itself was already dead before the job ran; the job only records it.
    assert.equal((await users.findInvite(lapsed.token)).state, 'expired');
    assert.equal((await users.findInvite(open.token)).state, 'open');

    const second = await runJobNow('invites.expire');
    assert.equal(second.result.expired, 0);
    assert.equal((await expiryRows(lapsed.userId)).length, 1);
  });

  test('a new link that also runs out gets its own record', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const req = { user: { id: admin.id } };
    const one = await users.createInvite({ email: 'twice@example.org', roles: ['field'], invitedBy: admin.id }, req);
    await ageInvite(one.inviteId, 8);
    await runJobNow('invites.expire');
    const two = await users.createInvite({ email: 'twice@example.org', roles: ['field'], invitedBy: admin.id }, req);
    await ageInvite(two.inviteId, 8);
    await runJobNow('invites.expire');
    const ids = (await expiryRows(one.userId)).map((r) => Number(r.after.inviteId));
    assert.deepEqual(ids, [one.inviteId, two.inviteId]);
  });
});

describe('email_log.prune', () => {
  test('deletes rows older than 180 days and keeps the rest', async () => {
    const row = (to, daysAgo) => ({
      to_email: to,
      template_key: 'staff_invite',
      subject: 'Test',
      status: 'logged',
      created_at: db.raw('now() - make_interval(days => ?)', [daysAgo]),
    });
    await db('email_log').insert([row('old@example.org', 181), row('edge@example.org', 179), row('new@example.org', 0)]);

    const first = await runJobNow('email_log.prune');
    assert.equal(first.result.deleted, 1);
    const left = (await db('email_log').whereIn('to_email', ['old@example.org', 'edge@example.org', 'new@example.org']).pluck('to_email')).sort();
    assert.deepEqual(left, ['edge@example.org', 'new@example.org']);

    const second = await runJobNow('email_log.prune');
    assert.equal(second.result.deleted, 0);
  });
});
