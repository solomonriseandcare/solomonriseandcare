// Sign-in leftovers (final polish R27; DECISIONS §92's deferred list) and the Activity
// flag for self-approvals (R54):
//   - Unlock now on Team → person: admins with a fresh sign-in code; audited
//     auth.unlock; clears the database-held locks and this instance's per-address
//     password locks, and says a lock another instance holds lapses on its own;
//   - escalating code locks: 15 minutes, then 1 hour, then 24 hours within a day, reset
//     by a completed sign-in or Unlock now (the "clock" here is the timestamps of the
//     earlier lockouts and of the lock itself, which the test sets);
//   - security alerts to the owner and the admins on any lockout and on a wrong code
//     after the right password, at most 3 an hour about one account;
//   - Activity shows repeated tries with an unknown email once per place per day;
//   - Activity reads an admin's decision on their own entry as such, and filters them.

// Set-up: one database (plain seed). `admin` is a real signed-in admin (through the
// pages) used to open Team and Activity. Many tests call the users service directly
// (startAttempt and failAttempt are what /login and /mfa call per try) with a fake
// request object, so lock lengths can be driven without dozens of HTTP round trips.
// The in-memory throttle and the rate limiters are reset before each test. Alert
// emails are sent after the sign-in answer, in the background: settleSignInAlerts()
// waits for them before a test reads email_log. In EMAIL_MODE=log they are only
// logged; one test swaps in a slow fake SES client to prove the answer never waits.
import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom, signedInCookie } from '../helpers/auth.js';

const { agent, request, db } = await createTestApp();
const users = await import('../../src/services/users.js');
const throttle = await import('../../src/services/signInThrottle.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { hashIp } = await import('../../src/services/audit.js');
const emailService = await import('../../src/services/email.js');

// An account signed in through the real pages, with its agent.
async function person(roles, opts = {}) {
  const user = await createUser({ roles, ...opts });
  const a = agent();
  await signIn(a, user);
  return { user, a };
}
async function staleMfa(userId) {
  await db.raw(`update "session" set sess = jsonb_set(sess::jsonb, '{mfaAt}', '0')::json where sess ->> 'userId' = ?`, [String(userId)]);
}
// The request fields the users service reads (address, request id); enough to call it
// directly without Express.
const fakeReq = (ip = '203.0.113.77') => ({ ip, id: `test-${randomBytes(3).toString('hex')}`, get: () => undefined, headers: {}, session: null, user: null });
const minutesLeft = async (userId) => {
  const row = await db('users').where({ id: userId }).first('locked_until');
  return row.locked_until ? Math.round((new Date(row.locked_until) - Date.now()) / 60000) : null;
};
/** Five wrong codes in a row, as /mfa counts them. */
async function lockWithCodes(userId) {
  let out;
  for (let i = 0; i < users.MAX_FAILED_LOGINS; i += 1) {
    const attempt = await users.startAttempt(userId);
    assert.ok(attempt.allowed, `try ${i + 1} allowed`);
    out = await users.failAttempt(userId, fakeReq(), 'wrong sign-in code', attempt);
  }
  assert.equal(out.locked, true);
  // The alerts go out after the answer (R27 review): let them finish before the next step.
  await users.settleSignInAlerts();
}
/** Let the code lock run out (the lock's own end moves into the past). */
const expireLock = (userId) => db('users').where({ id: userId }).update({ locked_until: db.raw("now() - interval '1 second'") });
const alertsAbout = (userId) => db('email_log').where({ related_type: 'user', related_id: String(userId) }).orderBy('id').select('template_key', 'to_email', 'subject');

let admin;
before(async () => {
  admin = await person(['admin'], { displayName: 'Ana Admin' });
});
beforeEach(async () => {
  throttle.resetSignInThrottle();
  await resetRateLimits();
});

// ---------------------------------------------------------------------------------

// An admin can unlock a person straight away instead of making them wait. It needs a
// recent sign-in code (it weakens a protection), is audited with what was cleared, and
// is honest that a per-address lock held in another server's memory cannot be reached
// and will lapse on its own.
describe('Unlock now (R27)', () => {
  test('clears the database locks, the ceiling count and this instance’s address locks; needs a fresh code; audited; says what it cannot reach', async () => {
    const target = await createUser({ roles: ['editor'], displayName: 'Lola Locked' });
    // Every kind of lock at once: wrong codes in the database, wrong passwords from one
    // place in this instance's memory, and the account-wide ceiling.
    await db('users').where({ id: target.id }).update({ failed_logins: 5, locked_until: db.raw("now() + interval '15 minutes'") });
    const key = throttle.passwordKey(target.id, { ip: '198.51.100.23' });
    for (let i = 0; i < throttle.MAX_FAILURES; i += 1) throttle.claim(key);
    assert.ok(throttle.lockedUntil(key));
    await db('audit_log').insert(Array.from({ length: users.ACCOUNT_PASSWORD_CEILING }, () => ({ action: 'auth.login_failure', entity_type: 'user', entity_id: String(target.id), reason: 'wrong password', actor_label: 'sign-in attempt' })));
    assert.equal((await users.passwordCeiling(target.id, fakeReq('192.0.2.200'))).refused, true);

    const panel = await admin.a.get(`/admin/team/${target.id}/panel`).expect(200);
    assert.match(panel.text, new RegExp(`href="/admin/team/${target.id}/unlock">Unlock now`));
    assert.match(panel.text, /Locked after too many wrong sign-in codes, until .*; wrong passwords locked it from one place; too many wrong passwords/);

    // A sign-in code from the last 15 minutes, like every account change on Team.
    await staleMfa(admin.user.id);
    const stale = await admin.a.get(`/admin/team/${target.id}/unlock`).expect(303);
    assert.match(stale.headers.location, /^\/mfa\?next=/);
    const fresh = await person(['admin']);
    const page = await fresh.a.get(`/admin/team/${target.id}/unlock`).expect(200);
    assert.match(page.text, /Unlock Lola Locked&#39;s account now\?/);
    assert.match(page.text, /a lock another server holds for wrong passwords from one place ends on its own, at most 24 hours after it started/);
    const res = await fresh.a.post(`/admin/team/${target.id}/unlock`).type('form').send({ _csrf: csrfFrom(page.text) }).expect(303);
    assert.equal(res.headers.location, `/admin/team?person=${target.id}#person`);
    const shown = await fresh.a.get(res.headers.location).expect(200);
    assert.match(shown.text, /Lola Locked&#39;s account is unlocked on this server\. A lock another server holds for wrong passwords from one place ends on its own \(at most 24 hours\)\./);

    const row = await db('users').where({ id: target.id }).first('failed_logins', 'locked_until');
    assert.deepEqual([row.failed_logins, row.locked_until], [0, null]);
    assert.equal(throttle.lockedUntil(key), null, 'this instance’s address lock is gone');
    assert.equal((await users.passwordCeiling(target.id, fakeReq('192.0.2.200'))).refused, false, 'the ceiling count starts again');
    const [audit] = await db('audit_log').where({ action: 'auth.unlock', entity_id: String(target.id) });
    assert.equal(audit.actor_user_id, fresh.user.id);
    assert.deepEqual(audit.before, { codeLocked: true, failedCodes: 5, addressLocksHere: 1, ceiling: true, codeLockouts: 0 });
    assert.equal(audit.after.codeLocked, false);
    // Nothing left to unlock: the action is not offered and its address goes back.
    const after = await fresh.a.get(`/admin/team/${target.id}/panel`).expect(200);
    assert.doesNotMatch(after.text, /Unlock now/);
    await fresh.a.get(`/admin/team/${target.id}/unlock`).expect(303);
  });

  test('admins only', async () => {
    const target = await createUser({ roles: ['field'], mfa: false });
    await db('users').where({ id: target.id }).update({ failed_logins: 5, locked_until: db.raw("now() + interval '15 minutes'") });
    for (const roles of [['editor'], ['viewer']]) {
      const { cookie } = await signedInCookie(roles);
      const res = await request.get(`/admin/team/${target.id}/unlock`).set('Cookie', cookie);
      assert.equal(res.status, 403, String(roles));
    }
    assert.ok((await db('users').where({ id: target.id }).first()).locked_until);
  });
});

// Repeated code lockouts within a day lengthen the lock (15 min, 1 hour, 24 hours), so a
// slow guesser gains nothing by waiting. The count is read from earlier auth.lockout
// rows in audit_log, which is why tests insert back-dated rows to set the clock.
describe('escalating code locks (R27)', () => {
  test('15 minutes, then 1 hour, then 24 hours within a day; a sign-in or Unlock now starts again', async () => {
    const u = await createUser({ roles: ['admin'] });
    await lockWithCodes(u.id);
    assert.ok(Math.abs((await minutesLeft(u.id)) - 15) <= 1, 'first lock: 15 minutes');
    await expireLock(u.id);
    await lockWithCodes(u.id);
    assert.ok(Math.abs((await minutesLeft(u.id)) - 60) <= 1, 'second lock within a day: 1 hour');
    await expireLock(u.id);
    await lockWithCodes(u.id);
    assert.ok(Math.abs((await minutesLeft(u.id)) - 24 * 60) <= 1, 'third: 24 hours');
    await expireLock(u.id);
    await lockWithCodes(u.id);
    assert.ok(Math.abs((await minutesLeft(u.id)) - 24 * 60) <= 1, 'and it stays at 24 hours');
    const lockouts = await db('audit_log').where({ action: 'auth.lockout', entity_id: String(u.id) }).orderBy('id');
    assert.deepEqual(lockouts.map((l) => l.after.scope), ['code', 'code', 'code', 'code']);
    assert.ok(Math.abs(lockouts[1].after.lockedMinutes - 60) <= 1);

    // A completed sign-in starts again at 15 minutes.
    await expireLock(u.id);
    await users.recordLogin(u.id, fakeReq(), 'password+code');
    await lockWithCodes(u.id);
    assert.ok(Math.abs((await minutesLeft(u.id)) - 15) <= 1, 'after a sign-in: 15 minutes');

    // So does Unlock now.
    await users.unlockAccount(u.id, fakeReq());
    await lockWithCodes(u.id);
    assert.ok(Math.abs((await minutesLeft(u.id)) - 15) <= 1, 'after Unlock now: 15 minutes');
  });

  test('lockouts more than a day old do not count', async () => {
    const u = await createUser({ roles: ['admin'] });
    // Two earlier code lockouts 25 hours ago (the clock, as far as the count is
    // concerned: the audit log is append-only, so they are written with that time).
    const earlier = (hours) => ({ action: 'auth.lockout', entity_type: 'user', entity_id: String(u.id), actor_label: 'system', reason: '5 failed attempts', after: { lockedMinutes: 15, scope: 'code' }, at: db.raw(`now() - make_interval(hours => ${hours})`) });
    await db('audit_log').insert([earlier(25), earlier(25)]);
    assert.equal(await users.recentCodeLockouts(u.id), 0);
    await lockWithCodes(u.id);
    assert.ok(Math.abs((await minutesLeft(u.id)) - 15) <= 1, 'old lockouts: 15 minutes');
    // The same two within the day make the next lock the third: 24 hours.
    const v = await createUser({ roles: ['admin'] });
    await db('audit_log').insert([{ ...earlier(3), entity_id: String(v.id) }, { ...earlier(2), entity_id: String(v.id) }]);
    assert.equal(await users.recentCodeLockouts(v.id), 2);
    await lockWithCodes(v.id);
    assert.ok(Math.abs((await minutesLeft(v.id)) - 24 * 60) <= 1, 'third within a day: 24 hours');
  });
});

// The owner and every other admin are emailed on a lockout and on a wrong code after the
// right password (someone may have the password). At most 3 alerts an hour about one
// account, so an attacker cannot flood anyone's inbox, while every try stays in Activity.
describe('security alerts (R27)', () => {
  test('a password lockout from one place: the owner and every other admin are told, with the reason in words', async () => {
    const owner = await createUser({ roles: ['field'], displayName: 'Paul Password', mfa: false });
    const page = await agent().get('/login').set('X-Forwarded-For', '203.0.113.41').expect(200);
    const a = agent();
    const login = await a.get('/login').set('X-Forwarded-For', '203.0.113.41').expect(200);
    for (let i = 0; i < throttle.MAX_FAILURES; i += 1) {
      await a.post('/login').set('X-Forwarded-For', '203.0.113.41').type('form').send({ _csrf: csrfFrom(login.text), email: owner.email, password: `wrong ${i}` });
    }
    assert.ok(page.text);
    await users.settleSignInAlerts();
    const sent = await alertsAbout(owner.id);
    const toOwner = sent.filter((s) => s.template_key === 'lockout_alert');
    assert.equal(toOwner.length, 1);
    assert.equal(toOwner[0].to_email, owner.email);
    const toAdmins = sent.filter((s) => s.template_key === 'lockout_alert_admin');
    assert.ok(toAdmins.some((s) => s.to_email === admin.user.email), 'every active admin');
    assert.match(toAdmins[0].subject, /Paul Password’s account is locked/);
    const lockout = await db('audit_log').where({ action: 'auth.lockout', entity_id: String(owner.id) }).first();
    assert.equal(lockout.after.scope, 'address');
  });

  test('a code lockout and a wrong code after the right password; at most 3 alerts an hour about one account', async () => {
    const owner = await createUser({ roles: ['admin'], displayName: 'Cora Code' });
    // One wrong code: a wrong-code alert, to the owner and to the other admins (not
    // twice to the owner, who is an admin too).
    const attempt = await users.startAttempt(owner.id);
    await users.failAttempt(owner.id, fakeReq(), 'wrong sign-in code', attempt);
    await users.settleSignInAlerts();
    let sent = await alertsAbout(owner.id);
    assert.deepEqual(sent.filter((s) => s.template_key === 'wrong_code_alert').map((s) => s.to_email), [owner.email]);
    const adminCopies = sent.filter((s) => s.template_key === 'wrong_code_alert_admin');
    assert.ok(adminCopies.some((s) => s.to_email === admin.user.email));
    assert.ok(!adminCopies.some((s) => s.to_email === owner.email), 'the owner gets their own version only');

    // Four more wrong codes: the fifth locks, and that sends the lockout alert instead.
    for (let i = 0; i < 4; i += 1) {
      const t = await users.startAttempt(owner.id);
      await users.failAttempt(owner.id, fakeReq(), 'wrong sign-in code', t);
    }
    await users.settleSignInAlerts();
    sent = await alertsAbout(owner.id);
    const ownerAlerts = sent.filter((s) => ['wrong_code_alert', 'lockout_alert'].includes(s.template_key));
    // Three alerts an hour about one account: the first wrong code, then two more, then
    // nothing (the lockout itself was over the cap).
    assert.equal(ownerAlerts.length, users.ALERTS_PER_HOUR, 'capped at 3 an hour');
    assert.equal(await users.recentSignInAlerts(owner.id), 3);
    // The tries are all still in Activity.
    const failures = await db('audit_log').where({ action: 'auth.login_failure', entity_id: String(owner.id) }).count({ n: '*' });
    assert.equal(Number(failures[0].n), 5);

    // A fresh account's code lockout reads "wrong sign-in codes".
    const other = await createUser({ roles: ['viewer'], displayName: 'Viv Viewer' });
    await db('email_log').where({ related_type: 'user', related_id: String(other.id) }).del();
    await db('users').where({ id: other.id }).update({ failed_logins: 4 });
    const last = await users.startAttempt(other.id);
    await users.failAttempt(other.id, fakeReq(), 'wrong sign-in code', last);
    await users.settleSignInAlerts();
    const lockAlert = (await alertsAbout(other.id)).find((s) => s.template_key === 'lockout_alert');
    assert.ok(lockAlert, 'the lockout alert');
    const { renderEmail } = await import('../../src/services/email.js');
    const body = await renderEmail('lockout_alert', { name: 'Viv', reason: 'wrong sign-in codes', until: 'soon', link: 'x' });
    assert.match(body.text, /too many wrong sign-in codes/);
  });
});

describe('security alerts never hold the sign-in answer (R27 review: timing)', () => {
  after(() => emailService.setEmailTransportForTests());

  test('the 5th wrong password answers at once while a slow email is still going out; the alert is sent all the same', async () => {
    // A real address (not an example domain, which is only logged) so the owner's alert
    // goes through the stand-in SES client, which takes 2 s, like SES on a bad day.
    const tag = randomBytes(4).toString('hex');
    const owner = await createUser({ roles: ['field'], displayName: 'Sam Slow', mfa: false, email: `slow-${tag}@srca-mail-check.org` });
    const sends = [];
    emailService.setEmailTransportForTests({
      mode: 'ses',
      sesClient: {
        send: async (cmd) => {
          sends.push(cmd.input.Destination.ToAddresses[0]);
          await new Promise((r) => setTimeout(r, 2000));
          return { MessageId: `slow-${sends.length}` };
        },
      },
    });
    const ip = '203.0.113.88';
    const a = agent();
    const login = await a.get('/login').set('X-Forwarded-For', ip).expect(200);
    let last = 0;
    for (let i = 0; i < throttle.MAX_FAILURES; i += 1) {
      const started = Date.now();
      await a.post('/login').set('X-Forwarded-For', ip).type('form').send({ _csrf: csrfFrom(login.text), email: owner.email, password: `wrong ${i}` });
      last = Date.now() - started;
    }
    assert.ok(last < 1000, `the locking (5th) answer took ${last} ms: it must not wait for the alert`);
    assert.equal((await alertsAbout(owner.id)).filter((s) => s.template_key === 'lockout_alert').length, 0, 'not yet written: the email is still on its way');
    await users.settleSignInAlerts();
    const toOwner = (await db('email_log').where({ related_type: 'user', related_id: String(owner.id), template_key: 'lockout_alert' }).select('to_email', 'status'));
    assert.deepEqual(toOwner, [{ to_email: owner.email, status: 'sent' }], 'the alert still went out');
    assert.ok(sends.includes(owner.email));
  });
});

// ---------------------------------------------------------------------------------

// Bots trying random emails would bury the history. Tries with an unknown email from one
// place (the hashed address) on one day collapse into one row with a count; the hash
// itself is never shown.
describe('Activity: unknown emails once per place per day (R27)', () => {
  test('repeated tries from one place on one day are one row with their count', async () => {
    const placeA = hashIp(`198.51.100.${Math.floor(Math.random() * 200)}`);
    const placeB = hashIp('192.0.2.99');
    const row = (ip, at) => ({ action: 'auth.login_failure', entity_type: 'user', entity_id: null, reason: 'unknown account', actor_label: 'sign-in attempt', ip_hash: ip, at });
    await db('audit_log').insert([
      ...Array.from({ length: 5 }, (_, i) => row(placeA, db.raw(`now() - make_interval(secs => ${i * 5})`))),
      row(placeB, db.raw('now()')),
      row(placeB, db.raw("now() - interval '1 minute'")),
      row(placeA, db.raw("now() - interval '26 hours'")),
    ]);
    const res = await admin.a.get('/admin/activity?what=auth.login_failure').expect(200);
    const items = [...res.text.matchAll(/<li class="activity-list__item[^"]*" data-activity-id="\d+">[\s\S]*?<\/li>/g)].map((m) => m[0]).filter((li) => /Reason: unknown account/.test(li));
    const repeats = items.map((li) => /data-activity-repeat>([^<]+)</.exec(li)?.[1] ?? null);
    // Today's two places are on the first page, newest first, each once with its count.
    assert.deepEqual(repeats.filter(Boolean).sort(), ['2 tries with an email that is not an account, from the same place this day (shown once)', '5 tries with an email that is not an account, from the same place this day (shown once)']);
    assert.equal(items.filter((li) => /data-activity-repeat/.test(li)).length, 2);
    const { listActivity } = await import('../../src/services/activity.js');
    const listed = await listActivity({ what: 'auth.login_failure' }, { pageSize: 1000 });
    const unknown = listed.rows.filter((r) => r.reason === 'unknown account');
    assert.equal(unknown.length, 3, 'three rows: place A today, place B today, place A yesterday');
    assert.deepEqual(unknown.map((r) => r.repeatText === null), [false, false, true], 'a single try has no count');
    assert.doesNotMatch(res.text, new RegExp(placeA), 'the place itself is never shown');
  });
});

// An admin may approve an entry they sent themselves (a small team), but it must be
// visible: such rows read in words and have their own filter.
describe('Activity: an admin’s decision on their own entry (R54)', () => {
  test('each row reads “… an entry they sent themselves”; the filter returns only those', async () => {
    const own = (action, after = {}) => ({ action, entity_type: 'field_report', entity_id: `${randomBytes(4).toString('hex')}-own`, actor_user_id: admin.user.id, after: { ownEntry: true, status: 'approved', ...after } });
    await db('audit_log').insert([
      // As the projects lane writes them (reports.js): approveEntry carries storyId (null
      // or a drafted story's), confirmFieldStory the story and its consent record.
      own('report.approve', { storyId: null }),
      own('media.review'),
      own('report.approve', { storyId: 'b1a2c3d4-0000-4000-8000-000000000001', consentRecordId: 1 }),
      own('report.staff_edit'),
      { action: 'report.approve', entity_type: 'field_report', entity_id: 'someone-else', actor_user_id: admin.user.id, after: { status: 'approved' } },
    ]);
    const all = await admin.a.get('/admin/activity').expect(200);
    for (const words of ['approved an entry they sent themselves', 'decided on a photo in an entry they sent themselves', 'confirmed a story from an entry they sent themselves', 'corrected an entry they sent themselves']) {
      assert.match(all.text, new RegExp(`>Ana Admin ${words}`), words);
    }
    assert.match(all.text, /<option value="flag:own-entry">Approved their own entry<\/option>/);

    const res = await admin.a.get('/admin/activity?what=flag:own-entry').expect(200);
    const ids = [...res.text.matchAll(/data-activity-id="(\d+)"/g)].map((m) => m[1]);
    assert.equal(ids.length, 4);
    assert.match(res.text, /Matching activity \(4\)/);
    assert.doesNotMatch(res.text, /someone-else/);
    assert.match(res.text, /<option value="flag:own-entry" selected>Approved their own entry<\/option>/);
    assert.match(res.text, /Approved their own entry/);
    for (const li of res.text.match(/<li class="activity-list__item[\s\S]*?<\/li>/g) ?? []) assert.match(li, /Their own entry/);
  });
});

// A performance guard: 6,000 junk rows must not slow the list. Every query the list runs
// is captured and EXPLAINed; a per-row subquery or a nested loop over the whole log
// would grow with the flood, so either fails the test.
describe('Activity after a flood of unknown-email tries (R27 review: no subquery per row)', () => {
  test('3,000 tries from one place and 3,000 from rotating places: listed in well under a second, the plan runs no subquery per row, one row per place and day', async () => {
    const { listActivity } = await import('../../src/services/activity.js');
    const tz = 'Pacific/Guadalcanal';
    const place = hashIp(`192.0.2.${Math.floor(Math.random() * 200)}-flood`);
    const n = 3000;
    const unknownTry = `'auth.login_failure', 'user', null, 'unknown account', 'sign-in attempt'`;
    // One network: a try a second before noon three days ago in that zone (all one day).
    await db.raw(
      `insert into audit_log (action, entity_type, entity_id, reason, actor_label, ip_hash, at)
       select ${unknownTry}, ?, ((((now() at time zone ?)::date - 3) + time '12:00') at time zone ?) - make_interval(secs => g)
         from generate_series(1, ?) g`,
      [place, tz, tz, n],
    );
    // Bots rotating addresses: every try the newest (and only) one of its place.
    await db.raw(
      `insert into audit_log (action, entity_type, entity_id, reason, actor_label, ip_hash, at)
       select ${unknownTry}, 'rotating-' || g || '-' || ?, now() - make_interval(secs => g) from generate_series(1, ?) g`,
      [randomBytes(3).toString('hex'), n],
    );
    // Every query the list runs is captured, so the plans below are the list's own.
    const seen = [];
    const onQuery = (q) => seen.push(q);
    db.on('query', onQuery);
    try {
      for (const what of [undefined, 'auth.login_failure', 'flag:own-entry']) {
        const started = Date.now();
        await listActivity(what ? { what } : {}, { pageSize: 50, timeZone: tz });
        const took = Date.now() - started;
        assert.ok(took < 1000, `listActivity (${what ?? 'unfiltered'}) took ${took} ms`);
      }
    } finally {
      db.off('query', onQuery);
    }
    const listQueries = seen.filter((q) => /unknown_tries/.test(q.sql));
    assert.ok(listQueries.length >= 6, `the count and the page, three times (${listQueries.length})`);
    for (const q of listQueries) {
      // knex numbers the bindings in order ($1, $2, …); knex.raw takes them as ?.
      const plan = (await db.raw(`explain ${q.sql.replace(/\$\d+/g, '?')}`, q.bindings)).rows.map((r) => r['QUERY PLAN']).join('\n');
      assert.doesNotMatch(plan, /SubPlan/, `a subquery per row:\n${plan}`);
      // Nor a nested loop over the whole audit log (a join the planner may pick when its
      // statistics have not caught up with the flood).
      assert.doesNotMatch(plan, /Nested Loop/, `a nested loop:\n${plan}`);
    }

    const all = await listActivity({ what: 'auth.login_failure' }, { pageSize: 5000, timeZone: tz });
    const flood = all.rows.filter((r) => r.repeatText?.startsWith(`${n} tries`));
    assert.equal(flood.length, 1, 'one row for the place and day, with its count');
  });
});
