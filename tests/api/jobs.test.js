// Background jobs (§12): every job that exists so far is registered with its §12
// schedule; the advisory lock lets only one run happen at a time; "Expire invites"
// (hourly), the 180-day email_log prune (weekly) and the 08:00 overdue digest are each
// run twice through the real job runner to prove a rerun after a restart, or a second
// instance, changes nothing more. The digest's content is checked for what it must
// say and for what it must never carry (§15 minimal data), its wording for coming from
// the CMS (§8.1), and a rejected send for keeping the address out of the log.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp();
const { loadJobs, runJobNow, listJobs, registerJob, jobLockKey, nextRunAt } = await import('../../src/jobs.js');
const users = await import('../../src/services/users.js');
const email = await import('../../src/services/email.js');
const settings = await import('../../src/services/settings.js');
const { createUser } = await import('../helpers/auth.js');
const { REGISTRY_BY_KEY } = await import('../../src/content/registry.js');
const { DIGEST_LINES } = await import('../../src/content/pages/emails.js');
const { clearCache } = await import('../../src/services/cms.js');
const { logger } = await import('../../src/logger.js');

/** Publish words for a CMS key the way the CMS does: a version, the pointer, a cache clear. */
async function publish(key, textValue) {
  const decl = REGISTRY_BY_KEY.get(key);
  let block = await db('content_blocks').where({ key }).first();
  if (!block) {
    [block] = await db('content_blocks').insert({ key, page: decl.page, section: decl.section, label: decl.label, block_type: decl.type }).returning('*');
  }
  const { max } = await db('content_versions').where({ block_id: block.id }).max('version_no as max').first();
  const [v] = await db('content_versions').insert({ block_id: block.id, version_no: (max ?? 0) + 1, text_value: textValue }).returning('id');
  await db('content_blocks').where({ id: block.id }).update({ published_version_id: v.id });
  clearCache();
}

before(async () => {
  await loadJobs();
});

after(() => email.setEmailTransportForTests());

test('every §12 job that exists so far is registered with its schedule', () => {
  const byName = Object.fromEntries(listJobs().map((j) => [j.name, j.schedule]));
  assert.deepEqual(byName['checkins.generate'], { every: 'day', at: '02:00', tz: 'staff' });
  assert.deepEqual(byName['holidays.refresh'], { every: 'day', at: '03:00', tz: 'UTC' });
  // Weekly since the 2026-12 redesign (brief: a weekly summary on Mondays).
  assert.deepEqual(byName['digest.send'], { every: 'week', day: 'mon', at: '08:00', tz: 'staff' });
  assert.deepEqual(byName['invites.expire'], { every: 'hour', minute: 0 });
  assert.deepEqual(byName['email_log.prune'], { every: 'week', day: 'sun', at: '04:00', tz: 'UTC' });
  // New with the redesign: the batched entries email and the daily Cost Explorer reading.
  assert.deepEqual(byName['notify.entries'], { every: 'minutes', step: 15 });
  assert.deepEqual(byName['costs.fetch'], { every: 'day', at: '06:00', tz: 'UTC' });
});

describe('schedules', () => {
  const at = (iso) => Date.parse(iso);
  const iso = async (schedule, now) => new Date(await nextRunAt(schedule, at(now))).toISOString();

  test('every N minutes runs on the UTC clock, strictly after now', async () => {
    const q = { every: 'minutes', step: 15 };
    assert.equal(await iso(q, '2026-12-01T10:14:59.999Z'), '2026-12-01T10:15:00.000Z');
    assert.equal(await iso(q, '2026-12-01T10:15:00.000Z'), '2026-12-01T10:30:00.000Z', 'a slot just handled is not run again');
    assert.equal(await iso(q, '2026-12-01T23:50:00.000Z'), '2026-12-02T00:00:00.000Z');
    assert.equal(await iso({ every: 'minutes', step: 5 }, '2026-12-01T10:01:00.000Z'), '2026-12-01T10:05:00.000Z');
    assert.equal(await iso({ every: 'minutes', step: 30 }, '2026-12-01T10:31:00.000Z'), '2026-12-01T11:00:00.000Z');
  });

  test('a minutes step that does not divide the hour is refused', () => {
    for (const step of [0, 7, 45, 60, '15', undefined]) {
      assert.throws(() => registerJob(`test.step.${step}`, { every: 'minutes', step }, async () => {}), /step must be one of/, String(step));
    }
    assert.throws(() => registerJob('test.every', { every: 'fortnight' }, async () => {}), /day, hour, week or minutes/);
  });

  test('weekly: the next Monday 08:00 in the given zone', async () => {
    const mon = { every: 'week', day: 'mon', at: '08:00', tz: 'Pacific/Guadalcanal' };
    // Tuesday 1 December 2026 in Honiara (UTC+11) → Monday 7 December 08:00 = 6 Dec 21:00 UTC.
    assert.equal(await iso(mon, '2026-12-01T10:00:00Z'), '2026-12-06T21:00:00.000Z');
    // Exactly at the slot → the following week.
    assert.equal(await iso(mon, '2026-12-06T21:00:00Z'), '2026-12-13T21:00:00.000Z');
  });

  test('the new jobs run through the job runner', async () => {
    // With no entries waiting (and Cost Explorer off in tests) neither sends anything.
    const entries = await runJobNow('notify.entries');
    assert.equal(entries.ran, true);
    assert.equal(entries.result?.sent ?? 0, 0);
    assert.equal((await runJobNow('costs.fetch')).ran, true);
  });
});

describe('the job lock', () => {
  test('a run is skipped, not queued, while another instance holds the lock', async () => {
    const lastRun = () => listJobs().find((j) => j.name === 'digest.send').lastRun;
    assert.equal(lastRun(), null);
    // Another instance in the middle of the digest: its own connection holds the lock.
    const conn = await db.client.acquireConnection();
    try {
      await conn.query('select pg_advisory_lock($1::bigint)', [jobLockKey('digest.send')]);
      const skipped = await runJobNow('digest.send');
      assert.deepEqual(skipped, { ran: false });
      assert.equal(lastRun(), null, 'the job body never started');
    } finally {
      await conn.query('select pg_advisory_unlock($1::bigint)', [jobLockKey('digest.send')]);
      await db.client.releaseConnection(conn);
    }
    assert.equal((await runJobNow('digest.send')).ran, true, 'free again once the lock is released');
    assert.ok(lastRun() instanceof Date);
  });

  test('two runs started together: one runs, the other is turned away', async () => {
    let calls = 0;
    let release;
    const gate = new Promise((r) => (release = r));
    registerJob('test.slow', { every: 'day', at: '05:00', tz: 'UTC' }, async () => {
      calls += 1;
      await gate;
      return 'done';
    });
    const first = runJobNow('test.slow');
    // Let the first run take the lock before the second asks for it.
    while (calls === 0) await new Promise((r) => setTimeout(r, 5));
    const second = await runJobNow('test.slow');
    release();
    assert.deepEqual(second, { ran: false });
    assert.deepEqual(await first, { ran: true, result: 'done' });
    assert.equal(calls, 1);
  });

  test('two jobs never share a lock', () => {
    const keys = new Set(listJobs().map((j) => jobLockKey(j.name)));
    assert.equal(keys.size, listJobs().length);
  });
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

describe('digest.send', () => {
  const tag = `${process.pid}-${Date.now().toString(36)}`;
  const SHARED = `team-${tag}@solomonriseandcare.org`;
  let admin;
  let owner;
  let project;
  const ids = {};

  async function record({ name, type, ownerId = null, isExample = false }) {
    const t = await db('inquiry_types').where({ key: type }).first();
    const [r] = await db('crm_records')
      .insert({ display_name: name, record_kind: 'individual', relationship_type: type, country_code: 'US', owner_id: ownerId, is_example: isExample })
      .returning('id');
    const [c] = await db('crm_contacts')
      .insert({ record_id: r.id, name, email: `${name.toLowerCase().replace(/\W+/g, '.')}-${tag}@visitor.example.net`, is_primary: true })
      .returning('id');
    return { recordId: r.id, contactId: c.id, typeId: t.id };
  }

  async function inquiry(rec, { daysAgo = 0, hoursAgo = 0, ...extra }) {
    const [row] = await db('inquiries')
      .insert({
        record_id: rec.recordId,
        contact_id: rec.contactId,
        inquiry_type_id: rec.typeId,
        country_code: 'US',
        message: `Private message ${tag}: please call me on 555 0100`,
        organization_and_role: `Visitor Org ${tag}, director`,
        consent_to_contact: true,
        source_page: '/contact',
        submitted_at: new Date(Date.now() - daysAgo * 86_400_000 - hoursAgo * 3_600_000),
        ...extra,
      })
      .returning('id');
    return row.id;
  }

  before(async () => {
    admin = await createUser({ roles: ['admin'], displayName: 'Ana Admin' });
    owner = await createUser({ roles: ['editor'], displayName: 'Olu Owner', email: `owner-${tag}@solomonriseandcare.org` });
    await settings.setSetting('notification_email', SHARED, admin);
    await settings.setSetting('show_example_data', false, admin);
    settings.clearSettingsCache();

    // Overdue for the owner: 30 calendar days is well past 5 business days whatever
    // the holidays (none are stored in this database).
    const owned = await record({ name: 'Pat Private', type: 'funder', ownerId: owner.id });
    ids.owned = await inquiry(owned, { daysAgo: 30 });
    // Overdue with no owner: goes to the notification address.
    const unowned = await record({ name: 'Sam Secret', type: 'donor' });
    ids.unowned = await inquiry(unowned, { daysAgo: 12 });
    // Never in the digest: answered, spam, too recent, example data while hidden.
    ids.answered = await inquiry(unowned, { daysAgo: 30, first_staff_response_at: new Date() });
    ids.spam = await inquiry(unowned, { daysAgo: 30, is_spam: true, spam_reason: 'Test' });
    ids.recent = await inquiry(unowned, { hoursAgo: 2 });
    const example = await record({ name: 'Example Person', type: 'donor', isExample: true });
    ids.example = await inquiry(example, { daysAgo: 30, is_example: true });

    // A project with two overdue check-ins and one that is only due.
    const type = await db('project_types').first();
    const focus = await db('focus_areas').first();
    const province = await db('provinces').first();
    [project] = await db('projects')
      .insert({
        slug: `digest-${tag}`,
        name: `Digest test project ${tag}`,
        project_type_id: type.id,
        focus_area_id: focus.id,
        province_id: province.id,
        area_label: 'Test area',
        status: 'active',
        start_date: db.raw("current_date - 120"),
      })
      .returning('*');
    const [rule] = await db('project_checkin_rules')
      .insert({ project_id: project.id, name: 'Monthly visit', entry_type: 'visit', schedule: 'monthly', start_date: project.start_date, due_window_days: 7 })
      .returning('*');
    await db('checkins').insert([
      { rule_id: rule.id, due_date: db.raw('srca_today() - 40') },
      { rule_id: rule.id, due_date: db.raw('srca_today() - 20') },
      { rule_id: rule.id, due_date: db.raw('srca_today()') },
    ]);
  });

  after(async () => {
    await settings.setSetting('notification_email', null, admin);
    await settings.setSetting('show_example_data', true, admin);
    settings.clearSettingsCache();
  });

  function captureSes({ failFor } = {}) {
    const sent = [];
    email.setEmailTransportForTests({
      mode: 'ses',
      sesClient: {
        async send(cmd) {
          const to = cmd.input.Destination.ToAddresses[0];
          if (to === failFor) throw Object.assign(new Error('Throttled'), { name: 'TooManyRequestsException' });
          sent.push({ to, subject: cmd.input.Content.Simple.Subject.Data, text: cmd.input.Content.Simple.Body.Text.Data, html: cmd.input.Content.Simple.Body.Html.Data });
          return { MessageId: `msg-${sent.length}` };
        },
      },
    });
    return sent;
  }

  test('each person gets their own overdue items, and nothing private about the visitors', async () => {
    const digest = await email.buildOverdueDigest();
    const byTo = Object.fromEntries(digest.recipients.map((r) => [r.to, r]));
    assert.deepEqual(Object.keys(byTo).sort(), [owner.email, SHARED].sort(), 'the owner, and the notification address for the rest');
    assert.equal(digest.days, 5);

    assert.equal(byTo[owner.email].name, 'Olu Owner');
    assert.equal(byTo[owner.email].inquiryCount, 1);
    assert.equal(byTo[owner.email].checkinCount, 0, 'check-ins go to the notification address, not inquiry owners');
    assert.equal(byTo[SHARED].name, 'team', 'a shared inbox has no staff name');
    assert.equal(byTo[SHARED].inquiryCount, 1);
    assert.equal(byTo[SHARED].checkinCount, 2);
    assert.equal(byTo[SHARED].projectCount, 1);

    const ownerText = byTo[owner.email].data.summary;
    assert.match(ownerText, /^Inquiries with no reply after 5 business days: 1\n- Inquiry #\d+ \(Funder\): received \w{3}, \w{3} \d+(, \d{4})?; a reply was due by \w{3}, \w{3} \d+/);
    assert.ok(ownerText.includes(`Inquiry #${ids.owned} `));
    assert.doesNotMatch(ownerText, /check-in/i);

    const sharedText = byTo[SHARED].data.summary;
    assert.ok(sharedText.includes(`Inquiry #${ids.unowned} (Individual donor)`));
    assert.match(sharedText, new RegExp(`Overdue check-ins: 2, in 1 project\\n- Digest test project ${tag}: 2 overdue, the oldest due `));
    for (const left of ['answered', 'spam', 'recent', 'example']) {
      assert.ok(!sharedText.includes(`Inquiry #${ids[left]} `) && !ownerText.includes(`Inquiry #${ids[left]} `), `${left} inquiry left out`);
    }
  });

  test('the job sends one email per person, once a day, and retries only a failure', async () => {
    const first = captureSes({ failFor: SHARED });
    const run1 = await runJobNow('digest.send');
    assert.equal(run1.ran, true);
    assert.equal(run1.result.sent, 1);
    assert.equal(run1.result.failed, 1);
    assert.deepEqual(first.map((m) => m.to), [owner.email]);

    const mail = first[0];
    assert.equal(mail.subject, 'SRCA: items waiting for you');
    assert.match(mail.text, /^Hello Olu Owner,\n\nThese items are waiting for you:\n\nInquiries with no reply after 5 business days: 1\n- Inquiry #/);
    // Only inquiries wait on the owner, so the link opens the CRM's overdue list.
    assert.match(mail.text, /Open the staff site to follow up:\nhttp:\/\/[^\s]+\/admin\/crm\?filter=1&awaiting=1\n/);
    assert.match(mail.html, /<a href="http[^"]+\/admin\/crm\?filter=1&amp;awaiting=1">/);
    // §15 minimal data: no visitor name, address, organization or message.
    for (const secret of ['Pat Private', 'Sam Secret', '@visitor.example.net', 'Visitor Org', 'Private message', '555 0100']) {
      assert.ok(!mail.text.includes(secret) && !mail.html.includes(secret), `"${secret}" is not in the email`);
    }

    const second = captureSes();
    const run2 = await runJobNow('digest.send');
    assert.deepEqual(run2.result, { date: run1.result.date, sent: 1, skipped: 1, failed: 0 });
    assert.deepEqual(second.map((m) => m.to), [SHARED], 'only the failed one is tried again');
    assert.match(second[0].text, /^Hello team,/);
    assert.match(second[0].text, /Overdue check-ins: 2, in 1 project/);
    assert.match(second[0].text, /Open the staff site to follow up:\nhttp:\/\/[^\s]+\/admin\n/, 'check-ins too: admin Home has both cards');

    const third = captureSes();
    const run3 = await runJobNow('digest.send');
    assert.deepEqual(run3.result, { date: run1.result.date, sent: 0, skipped: 2, failed: 0 });
    assert.equal(third.length, 0);

    const logged = await db('email_log').where({ template_key: 'overdue_digest', related_type: 'digest', related_id: run1.result.date }).orderBy('id');
    assert.deepEqual(
      logged.map((r) => [r.to_email, r.status]),
      [
        [owner.email, 'sent'],
        [SHARED, 'failed'],
        [SHARED, 'sent'],
      ],
    );
  });

  test('a rejected send leaves the address out of the application log, and keeps it in email_log', async () => {
    // SES in the sandbox (§13) names the recipient in its rejection. Tomorrow's digest,
    // so today's rows checked above are untouched.
    email.setEmailTransportForTests({
      mode: 'ses',
      sesClient: {
        async send(cmd) {
          const to = cmd.input.Destination.ToAddresses[0];
          throw Object.assign(new Error(`Email address is not verified. The following identities failed the check in region AP-SOUTHEAST-2: ${to}`), {
            name: 'MessageRejected',
            $metadata: { httpStatusCode: 400 },
          });
        },
      },
    });
    const logged = [];
    const original = logger.error;
    logger.error = (...args) => logged.push(args);
    let out;
    try {
      out = await email.sendOverdueDigest({ now: new Date(Date.now() + 86_400_000) });
    } finally {
      logger.error = original;
    }
    assert.equal(out.failed, 2);
    const lines = logged.filter(([, msg]) => msg === 'email: SES send failed');
    assert.equal(lines.length, 2);
    const rows = await db('email_log').where({ template_key: 'overdue_digest', related_id: out.date, status: 'failed' });
    for (const [obj] of lines) {
      const text = JSON.stringify(obj);
      for (const to of [owner.email, SHARED]) assert.ok(!text.includes(to), 'no recipient address in the log');
      assert.match(obj.error.message, /failed the check in region AP-SOUTHEAST-2: \[address\]/);
      assert.equal(obj.error.name, 'MessageRejected');
      assert.equal(obj.error.httpStatus, 400);
      const row = rows.find((r) => r.id === obj.emailLogId);
      assert.ok(row, 'the log line points at its email_log row');
      assert.ok(row.error.includes(row.to_email), 'email_log keeps the full reason');
    }
  });

  test('every word of the list is the owner\'s to change (§8.1, §13)', async () => {
    const custom = {
      sharedInboxGreeting: 'office',
      inquiriesHeading: 'Waiting {days} days or more ({count}):',
      inquiriesHeadingOne: 'Waiting one day or more ({count}):',
      inquiryLine: '* No. {inquiry_number}, {inquiry_kind}, in since {received_on}, due {reply_due}',
      checkinsHeadingOne: 'Late visits: {count}',
      checkinLine: '* {project} has {count} late, first {date}',
    };
    try {
      for (const [name, words] of Object.entries(custom)) await publish(DIGEST_LINES[name], words);
      let byTo = Object.fromEntries((await email.buildOverdueDigest()).recipients.map((r) => [r.to, r]));
      assert.equal(byTo[SHARED].name, 'office');
      assert.match(byTo[owner.email].data.summary, new RegExp(`^Waiting 5 days or more \\(1\\):\\n\\* No\\. ${ids.owned}, Funder, in since \\w{3}, \\w{3} \\d+(, \\d{4})?, due \\w{3}, `));
      assert.match(byTo[SHARED].data.summary, new RegExp(`\\n\\nLate visits: 2\\n\\* Digest test project ${tag} has 2 late, first \\w{3}, `));

      // A reply limit of one business day uses the wording made for it.
      await settings.setSetting('inquiry_response_business_days', 1, admin);
      settings.clearSettingsCache();
      byTo = Object.fromEntries((await email.buildOverdueDigest()).recipients.map((r) => [r.to, r]));
      assert.match(byTo[owner.email].data.summary, /^Waiting one day or more \(1\):\n/);
    } finally {
      await settings.setSetting('inquiry_response_business_days', 5, admin);
      settings.clearSettingsCache();
      for (const name of Object.keys(custom)) await publish(DIGEST_LINES[name], REGISTRY_BY_KEY.get(DIGEST_LINES[name]).default);
    }
  });

  test('the list wording is declared for the editor with its tokens', () => {
    for (const key of Object.values(DIGEST_LINES)) {
      const block = REGISTRY_BY_KEY.get(key);
      assert.ok(block, `${key} is declared`);
      assert.equal(block.page, 'Emails');
      assert.equal(block.section, REGISTRY_BY_KEY.get('emails.overdue_digest.body').section, 'shown beside the digest\'s own subject and message');
      assert.equal(block.required, true);
    }
  });

  test('the counts are tokens the owner can use, e.g. in the subject', async () => {
    const out = await email.renderEmail('overdue_digest', { name: 'Ana', summary: 'x', inquiry_count: 3, checkin_count: 0, link: 'https://solomonriseandcare.org/admin' }, {
      subject: '{inquiry_count} inquiries and {checkin_count} check-ins need you',
    });
    assert.equal(out.subject, '3 inquiries and 0 check-ins need you');
  });

  test('nobody is emailed when nothing is overdue', async () => {
    await db('inquiries').whereIn('id', [ids.owned, ids.unowned]).update({ first_staff_response_at: new Date() });
    await db('projects').where({ id: project.id }).update({ status: 'paused' });
    const digest = await email.buildOverdueDigest();
    assert.deepEqual(digest.recipients, []);
    const sent = captureSes();
    const out = await email.sendOverdueDigest();
    assert.deepEqual([out.sent, out.failed, sent.length], [0, 0, 0]);
  });
});
