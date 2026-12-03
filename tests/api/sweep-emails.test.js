// Regression tests for the emails sweep (2026-12-02, the confirmed findings of the
// "emails" area), one describe per finding:
//   1. the quarterly report's test send reaches an admin whose own address stopped news
//      (DECISIONS §136: "a test send to yourself still works");
//   2. a Monday summary that was held (mail not ready) or failed is sent later the same
//      staff day by the hourly digest.retry job, and only once;
//   3. the weekly summary's help sends editors to Settings → Organization for the reply
//      limit (final polish R8 moved it there);
//   4. stuck AI drafts are swept by their own job, so a long resumed send (which holds
//      quarterly_report.send's lock) no longer delays the sweep;
//   5. a project update email with more than 50 new entries lists 50 and says there are
//      more (instead of leaving the oldest out without a word);
//   6. a contact's "Asked to stop" lists a stop for one project's updates, by name.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { csrfFrom, signedInCookie } from '../helpers/auth.js';
import * as fx from './email-mail-fixtures.js';

// Five connections, not the tests' usual three: in finding 4 a resumed send holds two
// (its job's lock and the report's own lock) while the sweep job takes two more, as
// they would on production's pool of ten.
const { request, db } = await createTestApp({ files: ['seed-demo.sql'], env: { DB_POOL_MAX: '5' } });
const qr = await import('../../src/services/quarterly-reports.js');
const email = await import('../../src/services/email.js');
const links = await import('../../src/services/email-links.js');
const notify = await import('../../src/services/notify.js');
const { applyUnsubscribe } = await import('../../src/services/email-suppress.js');
const { sendProjectUpdates } = await import('../../src/services/project-follow.js');
const { REGISTRY } = await import('../../src/content/registry.js');
const { loadJobs, listJobs, runJobNow } = await import('../../src/jobs.js');

qr.setSendIntervalForTests(0);
after(() => {
  qr.setDeliverForTests(null);
  email.setEmailTransportForTests();
});

let admin;
let csrf;
before(async () => {
  // Nobody from the demo data gets news: a send in this file reaches only its own people.
  await db('crm_contacts').update({ newsletter_opt_in: false, newsletter_opt_in_at: null, newsletter_opt_in_source: null });
  await fx.setSetting(db, 'show_example_data', false);
  await loadJobs();
  admin = await signedInCookie(['admin'], { email: `boss-${process.pid}@srca-mail-test.org`, displayName: 'Bea Boss' });
  csrf = csrfFrom((await request.get('/admin/inquiries/reports').set('Cookie', admin.cookie)).text);
});

const post = (path, form) => request.post(path).set('Cookie', admin.cookie).type('form').send({ _csrf: csrf, ...form });

async function newReport() {
  const options = await qr.quarterOptions();
  const res = await post('/admin/inquiries/reports', { quarter: options[1].key });
  assert.equal(res.status, 303);
  return Number(/\/reports\/(\d+)$/.exec(res.headers.location)[1]);
}

describe('1. a test send reaches an admin whose own address stopped news', () => {
  test('test_sent_at is recorded, the email is not suppressed and Send is no longer blocked by no_test', async () => {
    const id = await newReport();
    const me = await db('users').where({ id: admin.id }).first('email');
    // The admin pressed Stop on the link at the bottom of an earlier test email.
    await db.transaction((trx) => applyUnsubscribe(trx, { emailHash: links.emailHash(me.email), category: 'news', source: 'link' }, {}));
    const res = await post(`/admin/inquiries/reports/${id}/test`, {});
    assert.equal(res.status, 303);
    const row = await db('quarterly_reports').where({ id }).first('test_sent_at', 'edited_after_test');
    assert.ok(row.test_sent_at, 'the test was recorded');
    const log = await db('email_log').where({ related_type: 'quarterly_report_test', related_id: String(id) }).pluck('status');
    assert.deepEqual(log, ['logged']);
    const blockers = await qr.sendBlockers(await qr.getReport(id));
    assert.ok(!blockers.some((b) => b.code === 'no_test' || b.code === 'edited_after_test'), JSON.stringify(blockers));
  });

  test('the same stop still keeps the real news email from that address', async () => {
    const me = await db('users').where({ id: admin.id }).first('email');
    const out = await email.sendEmail({ to: me.email, templateKey: 'quarterly_report', data: { name: 'Bea', subject: 'Hi', report: 'Words' } });
    assert.equal(out.status, 'suppressed');
  });
});

describe('2. a held Monday summary is sent later the same staff day', () => {
  let staff;
  before(async () => {
    staff = await signedInCookie(['admin'], { email: `monday-${process.pid}@srca-mail-test.org`, displayName: 'Mo Monday' });
    // Something waiting: one inquiry from a real (not example) contact.
    const type = await db('inquiry_types').first('id');
    const [rec] = await db('crm_records').insert({ display_name: 'Wren Writer', record_kind: 'individual', relationship_type: 'donor', country_code: 'SB' }).returning('id');
    const [c] = await db('crm_contacts').insert({ record_id: rec.id, name: 'Wren Writer', email: `wren-${process.pid}@visitor.example.net`, is_primary: true }).returning('id');
    await db('inquiries').insert({ record_id: rec.id, contact_id: c.id, inquiry_type_id: type.id, country_code: 'SB', message: 'Hello', consent_to_contact: true, source_page: '/contact' });
  });

  test('digest.retry runs hourly; it sends the held summary once, and nothing on a day with nothing held', async () => {
    assert.deepEqual(listJobs().find((j) => j.name === 'digest.retry')?.schedule, { every: 'hour', minute: 30 });
    const me = (await db('users').where({ id: staff.id }).first('email')).email;
    const rows = () => db('email_log').where({ template_key: 'overdue_digest', related_type: 'weekly_summary' }).whereRaw('lower(to_email::text) = ?', [me.toLowerCase()]).orderBy('id').pluck('status');

    // Nothing held yet: the retry sends nothing (it never starts a new summary itself).
    assert.equal((await runJobNow('digest.retry')).result.sent, 0);
    assert.deepEqual(await rows(), []);

    // Monday 08:00: mail is not ready, so the summary is held.
    email.setEmailTransportForTests({ mode: 'log', from: '' });
    const monday = await notify.sendWeeklySummary();
    assert.ok(monday.held >= 1);
    assert.deepEqual(await rows(), ['held']);

    // MAIL_FROM is set later that day: the next hourly retry sends it.
    email.setEmailTransportForTests();
    const retry = await runJobNow('digest.retry');
    assert.equal(retry.ran, true);
    assert.ok(retry.result.sent >= 1);
    assert.deepEqual(await rows(), ['held', 'logged']);

    // A second retry the same day sends nothing more.
    const again = await runJobNow('digest.retry');
    assert.equal(again.result.sent, 0);
    assert.deepEqual(await rows(), ['held', 'logged']);
  });
});

describe('3. the weekly summary help names the screen where the reply limit is set', () => {
  test('no email block sends editors to Inquiries → Automatic emails for the reply limit', () => {
    const heading = REGISTRY.find((d) => d.key === 'emails.overdue_digest.inquiries_heading');
    assert.ok(heading, 'the block exists');
    assert.match(heading.help, /reply limit set in Settings → Organization/);
    for (const d of REGISTRY.filter((b) => b.key.startsWith('emails.'))) {
      assert.ok(!/reply limit set in Inquiries → Automatic emails/.test(d.help ?? ''), `${d.key}: ${d.help}`);
    }
  });
});

describe('4. a long resumed send does not hold up the sweep of stuck AI drafts', () => {
  test('quarterly_report.sweep has its own job and runs while a send loop is going', async () => {
    assert.deepEqual(listJobs().find((j) => j.name === 'quarterly_report.sweep')?.schedule, { every: 'minutes', step: 5 });
    await fx.setSetting(db, 'news_sending_enabled', true);
    await fx.makePerson(db, { optIn: true, email: `reader1-${process.pid}@srca-mail-test.org` });
    await fx.makePerson(db, { optIn: true, email: `reader2-${process.pid}@srca-mail-test.org` });
    // Report A was Sending when the app restarted; the job resumes it.
    const a = await newReport();
    await db('quarterly_reports').where({ id: a }).update({ status: 'sending', recipient_count: 2, started_at: db.fn.now() });
    const b = await newReport();

    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    let reached;
    const delivering = new Promise((r) => {
      reached = r;
    });
    qr.setDeliverForTests(async (msg, real) => {
      reached();
      await gate;
      return real(msg);
    });
    const sending = runJobNow('quarterly_report.send');
    try {
      await delivering;
      // Meanwhile report B's AI call has been stuck for 15 minutes.
      await db('quarterly_reports').where({ id: b }).update({ status: 'drafting' });
      await db('ai_requests').insert({ purpose: 'quarterly_report', report_id: b, status: 'queued', created_at: db.raw("now() - interval '15 minutes'") });
      const sweep = await runJobNow('quarterly_report.sweep');
      assert.equal(sweep.ran, true);
      assert.equal(sweep.result.swept, 1);
      assert.equal((await db('quarterly_reports').where({ id: b }).first('status')).status, 'draft', 'back to Draft while A still sends');
    } finally {
      release();
      await sending;
      qr.setDeliverForTests(null);
    }
    assert.equal((await db('quarterly_reports').where({ id: a }).first('status')).status, 'sent');
  });
});

describe('5. a project update with more than 50 new entries says there are more', () => {
  test('60 entries in one window: 50 entry lines and the "more" line before the project link', async () => {
    const project = await fx.makeRealProject(db);
    await fx.setSetting(db, 'project_updates_enabled', true);
    const sent = [];
    email.setEmailTransportForTests({
      mode: 'ses',
      sesClient: {
        async send(c) {
          sent.push(c.input);
          return { MessageId: `m${sent.length}` };
        },
      },
    });
    try {
      const p = await fx.makePerson(db);
      await fx.follow(db, { projectId: project.id, contactId: p.contactId, since: new Date('2026-10-01T07:00:00Z') });
      for (let i = 0; i < 60; i += 1) await fx.approveEntry(db, project, new Date(Date.parse('2026-10-01T08:00:00Z') + i * 60_000));
      await sendProjectUpdates({ now: new Date('2026-10-02T07:00:00Z') });
      const mails = sent.filter((m) => m.Destination.ToAddresses[0] === p.email).map((m) => m.Content.Simple.Body.Text.Data);
      assert.equal(mails.length, 1);
      const text = mails[0];
      assert.equal((text.match(/^\d{1,2} \w+ 20\d\d: /gm) ?? []).length, 50);
      const more = text.indexOf('And more updates on the project’s page.');
      assert.ok(more > 0, 'the "more" line is in the email');
      assert.ok(more < text.indexOf(`/projects/${project.slug}`), 'before the project link');

      // With 50 or fewer, no "more" line.
      sent.length = 0;
      const q = await fx.makePerson(db);
      await fx.follow(db, { projectId: project.id, contactId: q.contactId, since: new Date('2026-10-02T07:00:00Z') });
      for (let i = 0; i < 3; i += 1) await fx.approveEntry(db, project, new Date(Date.parse('2026-10-02T08:00:00Z') + i * 60_000));
      await sendProjectUpdates({ now: new Date('2026-10-03T07:00:00Z') });
      const few = sent.filter((m) => m.Destination.ToAddresses[0] === q.email).map((m) => m.Content.Simple.Body.Text.Data);
      assert.equal(few.length, 1);
      assert.ok(!few[0].includes('And more updates'), 'no "more" line for 3 entries');
    } finally {
      email.setEmailTransportForTests();
    }
  });
});

describe('6. a stop for one project is listed under "Asked to stop"', () => {
  test('the project is named, on the page and in the data', async () => {
    const project = await fx.makeRealProject(db);
    const p = await fx.makePerson(db);
    await fx.follow(db, { projectId: project.id, contactId: p.contactId, since: new Date() });
    await db.transaction((trx) => applyUnsubscribe(trx, { emailHash: links.emailHash(p.email), category: 'project_updates', projectId: project.id, source: 'link' }, {}));
    const html = (await request.get(`/admin/inquiries/contacts/${p.recordId}/email-prefs`).set('Cookie', admin.cookie)).text;
    const row = /<dt>Asked to stop<\/dt><dd>([^<]*)<\/dd>/.exec(html);
    assert.ok(row, '"Asked to stop" is shown');
    assert.ok(row[1].includes(`updates on ${project.name}`), row[1]);
    assert.ok(row[1].includes('with the link in an email'), row[1]);
  });
});
