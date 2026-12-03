// Sending the quarterly report (final polish R14, R15, D1, house rule 19):
//   - a test to yourself first, and again after any edit; news_sending_enabled must be
//     on (test sends work either way);
//   - the confirmation page and the POST both need a sign-in code from the last 15
//     minutes; the page names the exact count; a changed count is caught;
//   - recipients: the opted-in person at their own address only (an organisation with
//     one opted-in person and two other addresses gets one email), deduplicated, minus
//     suppressed (all, news), spam-only, example contacts and reserved example domains;
//   - one report sending at a time, at most one a week;
//   - a cap on this send, continued by a later Send without loss or duplicates;
//   - a hit sending cap or "mail not ready" stops the loop with nothing lost, and the
//     5-minute job carries on; a crash mid-send resumes without sending anyone twice.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { csrfFrom, signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const qr = await import('../../src/services/quarterly-reports.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');
const { loadJobs, runJobNow } = await import('../../src/jobs.js');

qr.setSendIntervalForTests(0);
after(() => qr.setDeliverForTests(null));

let admin;
let csrf;
let seq = 0;

async function setSetting(key, value) {
  await db.raw('insert into settings (key, value) values (?, ?::jsonb) on conflict (key) do update set value = excluded.value', [key, JSON.stringify(value)]);
  clearSettingsCache();
}

const sidOf = (cookie) => decodeURIComponent(cookie.split('=')[1]).slice(2).split('.')[0];
async function setMfaAge(cookie, minutesAgo) {
  await db.raw("update session set sess = jsonb_set(sess::jsonb, '{mfaAt}', to_jsonb(?::bigint))::json where sid = ?", [Date.now() - minutesAgo * 60_000, sidOf(cookie)]);
}

const post = (path, form, cookie = admin.cookie) => request.post(path).set('Cookie', cookie).type('form').send({ _csrf: csrf, ...form });

/** A CRM record with one person; `others` are more addresses on the same record. */
async function person(email, { optIn = true, example = false, others = [], spamOnly = false } = {}) {
  seq += 1;
  const [rec] = await db('crm_records')
    .insert({ display_name: `Reader ${seq}`, record_kind: others.length ? 'organization' : 'individual', relationship_type: 'donor', country_code: 'SB', is_example: example })
    .returning(['id', 'created_at']);
  const [c] = await db('crm_contacts')
    .insert({ record_id: rec.id, name: `Reader ${seq}`, email, is_primary: true, newsletter_opt_in: optIn, newsletter_opt_in_at: optIn ? db.fn.now() : null, newsletter_opt_in_source: optIn ? 'form' : null })
    .returning('id');
  await db('crm_contact_emails').insert([{ record_id: rec.id, email, is_primary: true }, ...others.map((e) => ({ record_id: rec.id, email: e }))]);
  if (spamOnly) {
    const type = await db('inquiry_types').first('id');
    await db('inquiries').insert({ record_id: rec.id, contact_id: c.id, inquiry_type_id: type.id, country_code: 'SB', message: 'buy now', consent_to_contact: true, source_page: '/contact', submitted_at: db.raw('(select created_at from crm_records where id = ?)', [rec.id]), is_spam: true });
  }
  return { recordId: Number(rec.id), contactId: Number(c.id), email };
}

const hash = (email) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
const logged = (reportId) => db('email_log').where({ related_type: 'quarterly_report', related_id: String(reportId) }).select('to_email', 'status', 'subject');

/** A new report for the last quarter, with a test already sent. */
async function readyReport() {
  const options = await qr.quarterOptions();
  const res = await post('/admin/inquiries/reports', { quarter: options[1].key });
  assert.equal(res.status, 303);
  const id = Number(/\/reports\/(\d+)$/.exec(res.headers.location)[1]);
  await post(`/admin/inquiries/reports/${id}/test`, {}).expect(303);
  return id;
}

/** Let other reports' sends lie further back than a week. */
const ageOtherSends = () => db('quarterly_reports').whereNotNull('started_at').update({ started_at: db.raw("now() - interval '8 days'") });

const R = {};

before(async () => {
  // Nobody from the demo data asked for news; the people below are the whole list.
  await db('crm_contacts').update({ newsletter_opt_in: false, newsletter_opt_in_at: null, newsletter_opt_in_source: null });
  await setSetting('show_example_data', false);
  R.a = await person('ana@reader-mail.org');
  R.b = await person('Ben@Reader-Mail.org');
  R.org = await person('chair@village-trust.org', { others: ['office@village-trust.org', 'treasurer@village-trust.org'] });
  R.noOptIn = await person('quiet@reader-mail.org', { optIn: false });
  R.example = await person('demo@reader-mail.org', { example: true });
  R.reserved = await person('someone@example.org');
  R.spam = await person('spammer@reader-mail.org', { spamOnly: true });
  R.newsOff = await person('stopped@reader-mail.org');
  R.allOff = await person('stopped-all@reader-mail.org');
  await db('email_suppressions').insert([
    { email_hash: hash(R.newsOff.email), category: 'news', source: 'link' },
    { email_hash: hash(R.allOff.email), category: 'all', source: 'one_click' },
  ]);
  admin = await signedInCookie(['admin']);
  const page = await request.get('/admin/inquiries/reports').set('Cookie', admin.cookie);
  csrf = csrfFrom(page.text);
  await loadJobs();
});

beforeEach(async () => {
  qr.setDeliverForTests(null);
  await setMfaAge(admin.cookie, 0);
});

describe('who gets it', () => {
  test('the opted-in people at their own address, once each, and no one else', async () => {
    const list = await qr.listRecipients();
    assert.deepEqual(list.map((r) => r.email.toLowerCase()).sort(), ['ana@reader-mail.org', 'ben@reader-mail.org', 'chair@village-trust.org']);
  });

  test('with example data shown, example contacts at real-looking addresses are included', async () => {
    await setSetting('show_example_data', true);
    assert.ok((await qr.listRecipients()).some((r) => r.email === R.example.email));
    await setSetting('show_example_data', false);
  });
});

describe('before Send', () => {
  let id;
  before(async () => {
    id = await readyReport();
  });

  test('news switched off: Send is refused and explained; the test send still worked', async () => {
    await setSetting('news_sending_enabled', false);
    const row = await db('quarterly_reports').where({ id }).first();
    assert.ok(row.test_sent_at, 'the test went out with sending switched off');
    const tests = await db('email_log').where({ related_type: 'quarterly_report_test', related_id: String(id) });
    assert.equal(tests.length, 1);
    assert.match(tests[0].subject, /^\[Test\] /);
    const page = await request.get(`/admin/inquiries/reports/${id}`).set('Cookie', admin.cookie);
    assert.match(page.text, /Sending news is switched off/);
    const res = await post(`/admin/inquiries/reports/${id}/send`, { expected: '3' });
    assert.equal(res.status, 409);
    assert.equal((await logged(id)).length, 0);
  });

  test('a test is needed first, and again after an edit', async () => {
    await setSetting('news_sending_enabled', true);
    const fresh = await qr.getReport(id);
    assert.deepEqual((await qr.sendBlockers(fresh)).map((b) => b.code), []);
    await db('quarterly_reports').where({ id }).update({ edited_after_test: true });
    const page = await request.get(`/admin/inquiries/reports/${id}/send`).set('Cookie', admin.cookie);
    assert.equal(page.status, 200);
    assert.match(page.text, /You changed the report after the last test/);
    assert.ok(!page.text.includes('Send now'), 'no Send button');
    await db('quarterly_reports').where({ id }).update({ edited_after_test: false, test_sent_at: null });
    const res = await post(`/admin/inquiries/reports/${id}/send`, { expected: '3' });
    assert.equal(res.status, 409);
    assert.match(res.text, /Send a test to yourself first/);
    await post(`/admin/inquiries/reports/${id}/test`, {}).expect(303);
  });

  test('the confirmation page and the POST both need a fresh sign-in code', async () => {
    await setMfaAge(admin.cookie, 16);
    const page = await request.get(`/admin/inquiries/reports/${id}/send`).set('Cookie', admin.cookie);
    assert.equal(page.status, 303);
    assert.match(page.headers.location, /^\/mfa\?next=/);
    const res = await post(`/admin/inquiries/reports/${id}/send`, { expected: '3' });
    assert.equal(res.status, 303);
    assert.match(res.headers.location, /^\/mfa/);
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'draft');
    assert.equal((await logged(id)).length, 0);
  });

  test('the page names the exact count, and a changed count is caught', async () => {
    const page = await request.get(`/admin/inquiries/reports/${id}/send`).set('Cookie', admin.cookie);
    assert.equal(page.status, 200);
    assert.match(page.text, /sends the report to <strong>3 people<\/strong>/);
    assert.match(page.text, /name="expected" value="3"/);
    const res = await post(`/admin/inquiries/reports/${id}/send`, { expected: '4' });
    assert.equal(res.status, 409);
    assert.match(res.text, /The number of people changed/);
    assert.equal((await logged(id)).length, 0);
  });

  test('a cap that is not a whole number is refused', async () => {
    const res = await post(`/admin/inquiries/reports/${id}/send`, { expected: '3', cap: '0' });
    assert.equal(res.status, 422);
    assert.match(res.text, /Enter a whole number of people/);
  });
});

describe('Send', () => {
  let id;
  before(async () => {
    await setSetting('news_sending_enabled', true);
    await ageOtherSends();
    id = await readyReport();
  });

  test('one email per person, each to their own address; the report ends Sent', async () => {
    const res = await post(`/admin/inquiries/reports/${id}/send`, { expected: '3' });
    assert.equal(res.status, 303);
    await qr.settleBackgroundForTests();
    const rows = await logged(id);
    assert.deepEqual(rows.map((r) => r.to_email.toLowerCase()).sort(), ['ana@reader-mail.org', 'ben@reader-mail.org', 'chair@village-trust.org']);
    assert.ok(rows.every((r) => r.status === 'logged' || r.status === 'sent'));
    const all = await db('email_log').whereIn('to_email', ['office@village-trust.org', 'treasurer@village-trust.org', R.noOptIn.email, R.example.email, R.reserved.email, R.spam.email, R.newsOff.email, R.allOff.email]);
    assert.equal(all.length, 0, 'nobody else got anything');
    const row = await db('quarterly_reports').where({ id }).first();
    assert.equal(row.status, 'sent');
    assert.equal(row.recipient_count, 3);
    assert.equal(row.sent_count, 3);
    assert.equal(row.sent_by, admin.id);
    assert.ok(row.started_at && row.finished_at);
    const audit = await db('audit_log').where({ action: 'quarterly_report.send', entity_id: String(id) }).first();
    assert.equal(audit.after.recipients, 3);
    assert.ok(!JSON.stringify(audit).includes('reader-mail'), 'the audit row has no address');
  });

  test('running the loop again sends nobody anything twice', async () => {
    await db('quarterly_reports').where({ id }).update({ status: 'sending' });
    const out = await qr.runSendLoop(id);
    assert.equal(out.stopped, 'finished');
    assert.equal((await logged(id)).length, 3);
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sent');
  });

  test('the words can’t change once sending began, and there is no one left to send to', async () => {
    const report = await qr.getReport(id);
    assert.equal(qr.isEditable(report), false);
    assert.ok((await qr.sendBlockers(report)).some((b) => b.code === 'no_one'));
  });

  test('another report can’t start within a week, nor while one is sending', async () => {
    const other = await readyReport();
    let blockers = (await qr.sendBlockers(await qr.getReport(other))).map((b) => b.code);
    assert.ok(blockers.includes('too_soon'));
    await ageOtherSends();
    await db('quarterly_reports').where({ id }).update({ status: 'sending' });
    blockers = (await qr.sendBlockers(await qr.getReport(other))).map((b) => b.code);
    assert.ok(blockers.includes('other_sending'));
    await db('quarterly_reports').where({ id }).update({ status: 'sent' });
  });
});

describe('a capped send, a sending cap, mail not ready and a crash', () => {
  const extra = [];
  before(async () => {
    for (let i = 0; i < 4; i += 1) extra.push(await person(`more-${i}@reader-mail.org`));
  });
  beforeEach(ageOtherSends);

  test('Send to at most 2 now, then the rest with a later Send, nobody twice', async () => {
    const id = await readyReport();
    await post(`/admin/inquiries/reports/${id}/send`, { expected: '7', cap: '2' }).expect(303);
    await qr.settleBackgroundForTests();
    assert.equal((await logged(id)).length, 2);
    let row = await db('quarterly_reports').where({ id }).first();
    assert.equal(row.status, 'sent');
    assert.equal(row.recipient_count, 2);
    const page = await request.get(`/admin/inquiries/reports/${id}`).set('Cookie', admin.cookie);
    assert.match(page.text, /Send to 5 people/);
    await post(`/admin/inquiries/reports/${id}/send`, { expected: '5' }).expect(303);
    await qr.settleBackgroundForTests();
    const rows = await logged(id);
    assert.equal(rows.length, 7);
    assert.equal(new Set(rows.map((r) => r.to_email.toLowerCase())).size, 7, 'nobody twice');
    row = await db('quarterly_reports').where({ id }).first();
    assert.deepEqual([row.status, row.sent_count, row.recipient_count], ['sent', 7, 7]);
  });

  test('a sending cap stops the loop; the job carries on later with nothing lost', async () => {
    const id = await readyReport();
    let n = 0;
    qr.setDeliverForTests((msg, real) => {
      n += 1;
      return n === 3 ? Promise.resolve({ id: null, status: 'capped', providerMessageId: null, error: null }) : real(msg);
    });
    await post(`/admin/inquiries/reports/${id}/send`, { expected: '7' }).expect(303);
    await qr.settleBackgroundForTests();
    assert.equal((await logged(id)).length, 2);
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sending', 'still sending');
    qr.setDeliverForTests(null);
    await runJobNow('quarterly_report.send');
    const rows = await logged(id);
    assert.equal(rows.length, 7);
    assert.equal(new Set(rows.map((r) => r.to_email.toLowerCase())).size, 7);
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sent');
  });

  test('mail not ready holds the send: nobody counted, nothing lost, carried on later', async () => {
    const id = await readyReport();
    qr.setDeliverForTests((msg) => db('email_log').insert({ to_email: msg.to, template_key: msg.templateKey, subject: 'x', status: 'held', related_type: msg.related.type, related_id: String(msg.related.id) }).then(() => ({ id: null, status: 'held', providerMessageId: null, error: null })));
    await post(`/admin/inquiries/reports/${id}/send`, { expected: '7' }).expect(303);
    await qr.settleBackgroundForTests();
    let row = await db('quarterly_reports').where({ id }).first();
    assert.equal(row.status, 'sending');
    assert.equal(row.sent_count, 0);
    qr.setDeliverForTests(null);
    await runJobNow('quarterly_report.send');
    row = await db('quarterly_reports').where({ id }).first();
    assert.deepEqual([row.status, row.sent_count], ['sent', 7]);
    const done = (await logged(id)).filter((r) => r.status !== 'held');
    assert.equal(done.length, 7);
  });

  test('five failures in a row stop the loop; an address that keeps failing is given up after three tries', async () => {
    const id = await readyReport();
    const bad = 'ana@reader-mail.org';
    const fail = (msg) => db('email_log').insert({ to_email: msg.to, template_key: msg.templateKey, subject: 'x', status: 'failed', related_type: msg.related.type, related_id: String(msg.related.id) }).then(() => ({ id: null, status: 'failed' }));
    qr.setDeliverForTests((msg) => fail(msg));
    await post(`/admin/inquiries/reports/${id}/send`, { expected: '7' }).expect(303);
    await qr.settleBackgroundForTests();
    assert.equal((await logged(id)).filter((r) => r.status === 'failed').length, 5, 'stopped after five in a row');
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sending');
    // SES works again, except for one address.
    qr.setDeliverForTests((msg, real) => (msg.to.toLowerCase() === bad ? fail(msg) : real(msg)));
    for (let i = 0; i < 3; i += 1) await runJobNow('quarterly_report.send');
    const row = await db('quarterly_reports').where({ id }).first();
    assert.equal(row.status, 'sent');
    assert.equal(row.sent_count, 6);
    assert.equal(row.failed_count, 1);
    assert.equal((await logged(id)).filter((r) => r.to_email.toLowerCase() === bad).length, 3, 'three tries, then given up');
  });

  test('three Sends pressed at once start one send', async () => {
    const id = await readyReport();
    // A cold settings cache: the claim must read settings on its own connection while
    // the other presses hold theirs waiting on its lock (the test pool has 3).
    clearSettingsCache();
    const results = await Promise.all([1, 2, 3].map(() => post(`/admin/inquiries/reports/${id}/send`, { expected: '7' })));
    assert.deepEqual(results.map((r) => r.status).sort(), [303, 409, 409]);
    await qr.settleBackgroundForTests();
    const rows = await logged(id);
    assert.equal(rows.length, 7);
    assert.equal(new Set(rows.map((r) => r.to_email.toLowerCase())).size, 7);
    assert.equal((await db('audit_log').where({ action: 'quarterly_report.send', entity_id: String(id) })).length, 1);
  });

  test('a crash mid-send resumes without sending anyone twice', async () => {
    const id = await readyReport();
    // As if the server stopped after two emails: Sending, two already logged.
    const list = await qr.listRecipients();
    await db('quarterly_reports').where({ id }).update({ status: 'sending', recipient_count: list.length, started_at: db.fn.now() });
    for (const r of list.slice(0, 2)) await db('email_log').insert({ to_email: r.email, template_key: 'quarterly_report', subject: 's', status: 'logged', related_type: 'quarterly_report', related_id: String(id) });
    // A loop already running (its lock held) is left alone by the job.
    const [first, second] = await Promise.all([qr.runSendLoop(id), qr.runSendLoop(id)]);
    assert.deepEqual([first.ran, second.ran].sort(), [false, true]);
    const rows = await logged(id);
    assert.equal(rows.length, list.length);
    assert.equal(new Set(rows.map((r) => r.to_email.toLowerCase())).size, list.length);
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sent');
  });
});
