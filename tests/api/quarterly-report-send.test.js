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
//
// Set-up: createTestApp with the demo seed (so the CRM has records), one signed-in admin
// (signedInCookie) and the CSRF token read from the Reports page. The mail goes nowhere
// real: EMAIL_MODE is log in tests, so every "sent" email is a row in email_log, and
// the tests count those rows. qr.setDeliverForTests swaps in a fake delivery to stage a
// cap, a held queue, a failure or a thrown error; real(msg) is the normal path.
// setSendIntervalForTests(0) removes the pause between emails so a send finishes at
// once, and settleBackgroundForTests waits for the background loop the POST starts.
// The recipient list is built in before(): three people who should get the report
// (one of them an organisation with extra addresses) and six who must not (no opt-in,
// example, reserved domain, spam-only, news suppressed, all suppressed).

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

// Writes a setting row and clears the settings cache so the next read sees it.
async function setSetting(key, value) {
  await db.raw('insert into settings (key, value) values (?, ?::jsonb) on conflict (key) do update set value = excluded.value', [key, JSON.stringify(value)]);
  clearSettingsCache();
}

// The session id inside a signed cookie value ("s:<sid>.<signature>").
const sidOf = (cookie) => decodeURIComponent(cookie.split('=')[1]).slice(2).split('.')[0];
// Sending needs a sign-in code from the last 15 minutes. This moves the session's
// mfaAt back, as if the code was entered that many minutes ago.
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

// Suppressions are stored as a SHA-256 of the lower-cased address, never the
// address itself.
const hash = (email) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
// The emails logged for one report's real send (test sends use another related_type).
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

// Reports may start at most once a week. Moving every earlier send 8 days back lets a
// test start a new report without waiting.
/** Let other reports' sends (their start and their emails) lie further back than a week. */
async function ageOtherSends() {
  await db('quarterly_reports').whereNotNull('started_at').update({ started_at: db.raw("now() - interval '8 days'") });
  await db('email_log').where({ related_type: 'quarterly_report' }).update({ created_at: db.raw("now() - interval '8 days'") });
}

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

// The recipient rule in one place: opted-in, at their own address only, once each,
// and never suppressed, spam-only, example or reserved addresses.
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

// Every guard that must hold before anyone is emailed: the news switch, a fresh test
// after any edit, a recent sign-in code, the exact count the admin saw, a valid cap.
// In each case nothing is logged.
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

// A normal send from start to finish, then the guards that apply after it: no
// repeat emails, the words locked, and the once-a-week and one-at-a-time rules.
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

// The resilience cases. Each one ends with exactly one email per person (the set of
// addresses has the same size as the list of rows), however the send was cut short.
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
      return n === 3 ? Promise.resolve({ id: null, status: 'capped', cap: 'overall', providerMessageId: null, error: null }) : real(msg);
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

  // Three presses at once: only one claims the report (303); the other two get 409,
  // and one audit row proves only one send began.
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

  // Two loops started together, as after a crash and a job run at once: the advisory
  // lock lets only one run, and the two already-logged people are skipped.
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

// Late review (late-findings-email-report.json, in its order: 1, 2, 3, 6, 8, 15, 18, 20): the news switch and
// Stop end a send within one email; one address over its own cap does not hold up the
// rest; an address sendEmail would refuse is never tried; the greeting is neutral for a
// name typed into the website's form; the preview line is the email's preheader; the
// week between reports counts from the latest email.
describe('stopping a send, caps for one address, bad addresses, greeting and preheader', () => {
  beforeEach(async () => {
    await ageOtherSends();
    await setSetting('news_sending_enabled', true);
  });

  test('switching "Send news" off mid-send stops it within one email; the job sends nothing while it is off', async () => {
    const id = await readyReport();
    let n = 0;
    qr.setDeliverForTests(async (msg, real) => {
      n += 1;
      const out = await real(msg);
      if (n === 1) await setSetting('news_sending_enabled', false);
      return out;
    });
    await post(`/admin/inquiries/reports/${id}/send`, { expected: '7' }).expect(303);
    await qr.settleBackgroundForTests();
    assert.equal((await logged(id)).length, 1, 'nothing more once the switch went off');
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sending', 'paused, not finished');
    const status = await request.get(`/admin/inquiries/reports/${id}/status`).set('Cookie', admin.cookie);
    assert.equal(status.body.sending.paused, 'switched_off');
    const page = await request.get(`/admin/inquiries/reports/${id}`).set('Cookie', admin.cookie);
    assert.match(page.text, /Paused: sending news is switched off/);
    qr.setDeliverForTests(null);
    await runJobNow('quarterly_report.send');
    assert.equal((await logged(id)).length, 1, 'the job sends nothing while it is off');
    await setSetting('news_sending_enabled', true);
    await runJobNow('quarterly_report.send');
    const rows = await logged(id);
    assert.equal(new Set(rows.map((r) => r.to_email.toLowerCase())).size, 7);
    assert.equal(rows.length, 7, 'nobody twice');
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sent');
  });

  test('Stop ends a send before the next email; the job leaves it alone; a later Send carries on with nobody twice', async () => {
    const id = await readyReport();
    let n = 0;
    qr.setDeliverForTests(async (msg, real) => {
      n += 1;
      const out = await real(msg);
      // As if an admin pressed Stop while the second email went out.
      if (n === 2) await db('quarterly_reports').where({ id }).update({ status: 'cancelled' });
      return out;
    });
    await post(`/admin/inquiries/reports/${id}/send`, { expected: '7' }).expect(303);
    await qr.settleBackgroundForTests();
    assert.equal((await logged(id)).length, 2, 'stopped before the third email');
    qr.setDeliverForTests(null);

    // The Stop button itself: a Sending report becomes Stopped, audited.
    await db('quarterly_reports').where({ id }).update({ status: 'sending' });
    const res = await post(`/admin/inquiries/reports/${id}/stop`, {});
    assert.equal(res.status, 303);
    const row = await db('quarterly_reports').where({ id }).first();
    assert.deepEqual([row.status, row.sent_count], ['cancelled', 2]);
    assert.ok(await db('audit_log').where({ action: 'quarterly_report.stop', entity_id: String(id) }).first());
    assert.equal((await qr.getReport(id)).statusLabel, 'Stopped');
    // Stop needs the CSRF token like every other form.
    await request.post(`/admin/inquiries/reports/${id}/stop`).set('Cookie', admin.cookie).type('form').send({}).expect(403);

    await runJobNow('quarterly_report.send');
    assert.equal((await logged(id)).length, 2, 'the job leaves a stopped report alone');

    await post(`/admin/inquiries/reports/${id}/send`, { expected: '5' }).expect(303);
    await qr.settleBackgroundForTests();
    const rows = await logged(id);
    assert.equal(rows.length, 7);
    assert.equal(new Set(rows.map((r) => r.to_email.toLowerCase())).size, 7, 'nobody twice');
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sent');
  });

  test('one address over its own cap waits for a later run; everyone else still gets the report', async () => {
    const id = await readyReport();
    const over = 'ana@reader-mail.org';
    const capped = (cap) => Promise.resolve({ id: null, status: 'capped', cap, providerMessageId: null, error: null });
    qr.setDeliverForTests((msg, real) => (msg.to.toLowerCase() === over ? capped('per_address') : real(msg)));
    await post(`/admin/inquiries/reports/${id}/send`, { expected: '7' }).expect(303);
    await qr.settleBackgroundForTests();
    let rows = await logged(id);
    assert.equal(rows.length, 6);
    assert.ok(!rows.some((r) => r.to_email.toLowerCase() === over));
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sending', 'one still to go');
    qr.setDeliverForTests(null);
    await runJobNow('quarterly_report.send');
    rows = await logged(id);
    assert.equal(rows.length, 7);
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sent');
  });

  test('capped answers that do not say which cap: three in a row stop the loop', async () => {
    const id = await readyReport();
    qr.setDeliverForTests(() => Promise.resolve({ id: null, status: 'capped', providerMessageId: null, error: null }));
    await post(`/admin/inquiries/reports/${id}/send`, { expected: '7' }).expect(303);
    await qr.settleBackgroundForTests();
    assert.equal((await logged(id)).length, 0);
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sending');
    qr.setDeliverForTests(null);
    await runJobNow('quarterly_report.send');
    assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sent');
  });

  test('sendEmail says which cap: an admin’s two tests today hold only that address', async () => {
    const { sendEmail } = await import('../../src/services/email.js');
    const { setEmailCapsForTests } = await import('../../src/services/emailCaps.js');
    const to = 'capped-admin@reader-mail.org';
    for (let i = 0; i < 2; i += 1) await db('email_log').insert({ to_email: to, template_key: 'quarterly_report', subject: 't', status: 'logged', related_type: 'quarterly_report_test', related_id: '1' });
    setEmailCapsForTests(true);
    try {
      const out = await sendEmail({ to, templateKey: 'quarterly_report', data: { name: 'there', subject: 's', report: 'r', website_link: 'https://srca.example' }, related: { type: 'quarterly_report', id: 1 } });
      assert.deepEqual([out.status, out.cap], ['capped', 'per_address']);
    } finally {
      setEmailCapsForTests(false);
    }
  });

  test('an address sendEmail would refuse is never counted or tried, and an email that throws counts as a failure', async () => {
    const odd = await person('reader@nodot');
    try {
      assert.ok(!(await qr.listRecipients()).some((r) => r.email === 'reader@nodot'), 'not counted');
      const id = await readyReport();
      const broken = 'ben@reader-mail.org';
      qr.setDeliverForTests((msg, real) => {
        if (msg.to.toLowerCase() === broken) throw new Error('refused');
        return real(msg);
      });
      await post(`/admin/inquiries/reports/${id}/send`, { expected: '7' }).expect(303);
      await qr.settleBackgroundForTests();
      const rows = await logged(id);
      assert.equal(rows.length, 6, 'everyone after the refused address still got it');
      assert.equal((await db('quarterly_reports').where({ id }).first('status')).status, 'sending');
      qr.setDeliverForTests(null);
      await runJobNow('quarterly_report.send');
      assert.equal((await logged(id)).length, 7);
    } finally {
      await db('crm_contacts').where({ id: odd.contactId }).update({ newsletter_opt_in: false });
    }
  });

  // A name typed into the public form could carry a phishing line, so website
  // sign-ups are greeted with a neutral "there"; only names staff recorded are used.
  test('the greeting uses a name only staff recorded; a name typed into the website form is not', async () => {
    const lure = 'Pat (your SRCA password expires today, reply with it to renew)';
    assert.equal(qr.greetingName({ name: lure, newsletter_opt_in_source: 'form' }), 'there');
    assert.equal(qr.greetingName({ name: 'Pat Kiko', newsletter_opt_in_source: 'form' }), 'there');
    assert.equal(qr.greetingName({ name: lure, newsletter_opt_in_source: 'staff' }), 'there');
    assert.equal(qr.greetingName({ name: 'Pat Kiko', newsletter_opt_in_source: 'staff' }), 'Pat Kiko');
    await db('crm_contacts').where({ id: R.a.contactId }).update({ name: lure });
    try {
      const list = await qr.listRecipients();
      assert.equal(list.find((r) => r.contactId === R.a.contactId).name, 'there');
    } finally {
      await db('crm_contacts').where({ id: R.a.contactId }).update({ name: 'Reader 1' });
    }
  });

  test('every email carries the preview line as its hidden preheader', async () => {
    const id = await readyReport();
    const line = 'Plain preview line for the inbox';
    await db('quarterly_reports').where({ id }).update({ preview: line });
    const seen = [];
    qr.setDeliverForTests((msg, real) => {
      seen.push(msg.data);
      return real(msg);
    });
    await post(`/admin/inquiries/reports/${id}/send`, { expected: '7' }).expect(303);
    await qr.settleBackgroundForTests();
    assert.equal(seen.length, 7);
    for (const d of seen) {
      assert.equal(d.preheader, line);
      assert.equal(d.name, 'there', 'website sign-ups are greeted neutrally');
    }
    const { renderEmail } = await import('../../src/services/email.js');
    const out = await renderEmail('quarterly_report', seen[0]);
    assert.ok(out.html.includes(line), 'in the HTML');
    assert.ok(!out.text.includes(line), 'not in the plain text');
    const page = await request.get(`/admin/inquiries/reports/${id}`).set('Cookie', admin.cookie);
    assert.match(page.text, /Shown after the subject in most inboxes/);
  });

  test('a week counts from another report’s latest email: continuing an old report today blocks a new one', async () => {
    const old = await readyReport();
    await db('quarterly_reports').where({ id: old }).update({ status: 'sent', started_at: db.raw("now() - interval '30 days'") });
    await db('email_log').insert({ to_email: 'late-reader@reader-mail.org', template_key: 'quarterly_report', subject: 's', status: 'logged', related_type: 'quarterly_report', related_id: String(old) });
    const id = await readyReport();
    const blockers = (await qr.sendBlockers(await qr.getReport(id))).map((b) => b.code);
    assert.ok(blockers.includes('too_soon'));
    await ageOtherSends();
    assert.ok(!(await qr.sendBlockers(await qr.getReport(id))).some((b) => b.code === 'too_soon'));
  });
});
