// Final polish D5 / R11 in src/services/email.js: the line after the footer of every
// email, by its template's category (text and HTML, built in code even when the CMS words
// lost the link), the List-Unsubscribe headers on the SES command, the opaque link, the
// suppression list, the "mail not ready" hold (house rule 19), and the new caps.

// How sending works (src/services/email.js sendEmail): pick the template, render its CMS
// words with the data, add the category's line after the footer, check the
// suppression list and the caps, then either log it (EMAIL_MODE=log, the default in
// development and tests) or hand it to Amazon SES. Every outcome writes an email_log
// row: logged, sent, suppressed, capped, held or failed.
//
// The categories decide who may stop an email: news, project updates and automatic
// replies have a one-click stop link and List-Unsubscribe headers (what Gmail and
// Yahoo require of bulk senders); service emails (an applicant's decision) and account
// emails (invites, security alerts) cannot be stopped, and say why; staff alerts link to
// their own settings.
//
// Set-up: one database with seed-demo.sql. beforeEach puts the transport back to log
// mode; tests that need to read what SES would receive install fakeSes(), which
// records each command (and can fail on demand). Recipients use a made-up domain,
// because addresses at example.org are always only logged, never sent. No real email
// leaves the machine: the SES client is always the fake.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp({ files: ['seed-demo.sql'] });
const email = await import('../../src/services/email.js');
const links = await import('../../src/services/email-links.js');
const suppress = await import('../../src/services/email-suppress.js');
const caps = await import('../../src/services/emailCaps.js');
const { templates, TEMPLATES_BY_KEY, UNSUBSCRIBE_LINES } = await import('../../src/content/pages/emails.js');
const { REGISTRY_BY_KEY } = await import('../../src/content/registry.js');
const { clearCache } = await import('../../src/services/cms.js');
const { default: config } = await import('../../src/config.js');
const { createUser } = await import('../helpers/auth.js');

/** Publish words for a CMS key the way the CMS does: a version, the pointer, a cache clear. */
// Written straight to the CMS tables (not through versions.js) so a test can store words
// the editor would refuse, such as a line without its {unsubscribe_link} token.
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

/** A stand-in SES client that records every command. */
function fakeSes(fail = null) {
  const sent = [];
  return {
    sent,
    client: {
      async send(command) {
        sent.push(command.input);
        if (fail) {
          const err = new Error(fail.message ?? 'refused');
          err.name = fail.name;
          err.$metadata = { httpStatusCode: 400 };
          throw err;
        }
        return { MessageId: `m-${sent.length}` };
      },
    },
  };
}

// Fill every token a template declares: URL tokens with a plausible link, the rest with
// V_<name>, so a missing or misplaced token is easy to spot in the output.
const sampleData = (tpl) => Object.fromEntries(Object.entries(tpl.tokens).map(([name, d]) => [name, d.url ? `https://solomonriseandcare.org/x/${name}` : `V_${name}`]));
const lineDefault = (kind) => REGISTRY_BY_KEY.get(UNSUBSCRIBE_LINES[kind]).default;
const headerMap = (input) => Object.fromEntries((input.Content.Simple.Headers ?? []).map((h) => [h.Name, h.Value]));
const UNSUB = new RegExp(`${config.publicOrigin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/unsubscribe/([A-Za-z0-9_-]+)`);

let staff;
before(async () => {
  staff = await createUser({ roles: ['admin'], mfa: false, email: `staff-${process.pid}@srca-mail-test.org` });
});
beforeEach(() => email.setEmailTransportForTests({ mode: 'log' }));
after(() => {
  email.setEmailTransportForTests();
  caps.setEmailCapsForTests(false);
});

// Every template is sent once through the fake SES client and checked: its category's
// line in both text and HTML, a stop link whose token reads back to the right category
// (or staff account), and List-Unsubscribe headers only where a stop is allowed. The
// link is built in code, so even CMS words that lost the token still get it, and the
// token is encrypted with a fresh IV: no address or address hash can be read from it.
describe('the line after the footer, by category (D5)', () => {
  test('every template renders its category’s line in text and HTML, with a working link where it has one', async () => {
    const ses = fakeSes();
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client, replyTo: null });
    for (const tpl of templates) {
      // Not a reserved example domain, so the SES path runs.
      const realTo = tpl.category === 'staff' ? staff.email : `reader-${tpl.key.replaceAll('_', '-')}@srca-mail-test.org`;
      const before = ses.sent.length;
      const res = await email.sendEmail({ to: realTo, templateKey: tpl.key, data: sampleData(tpl), unsubscribe: tpl.category === 'project_updates' ? { projectId: 1 } : undefined });
      assert.equal(res.status, 'sent', `${tpl.key} sent`);
      const input = ses.sent[before];
      const text = input.Content.Simple.Body.Text.Data;
      const html = input.Content.Simple.Body.Html.Data;
      const [, after] = text.split('\n--\n');
      const kind = tpl.category;
      const words = lineDefault(kind).split('{')[0].trim();
      assert.ok(after.includes(words), `${tpl.key}: text has the ${kind} line (${words})`);
      assert.match(html, /class="email__unsubscribe"/, `${tpl.key}: HTML has the line`);
      const hasLink = ['news', 'project_updates', 'automatic', 'personal', 'staff'].includes(kind);
      if (hasLink) {
        const m = UNSUB.exec(text);
        assert.ok(m, `${tpl.key}: a link to stop`);
        assert.ok(html.includes(`<a href="${m[0]}">`), `${tpl.key}: the link is a link in HTML`);
        const token = links.readToken(m[1]);
        assert.ok(token, `${tpl.key}: the link's token is good`);
        if (kind === 'staff') assert.deepEqual([token.type, token.userId], ['staff', staff.id]);
        else assert.equal(token.category, kind === 'personal' ? 'automatic' : kind, `${tpl.key}: link stops its own category`);
        if (kind === 'project_updates') assert.equal(token.projectId, 1);
      } else {
        assert.doesNotMatch(text, /\/unsubscribe\//, `${tpl.key}: no stop link for ${kind}`);
      }
      const headers = headerMap(input);
      if (['news', 'project_updates', 'automatic'].includes(kind)) {
        assert.equal(headers['List-Unsubscribe'], `<${UNSUB.exec(text)[0]}>`, `${tpl.key}: List-Unsubscribe`);
        assert.equal(headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click', `${tpl.key}: one-click`);
      } else {
        assert.deepEqual(headers, {}, `${tpl.key}: no List-Unsubscribe for ${kind}`);
      }
    }
  });

  test('service and account lines say why they can’t be stopped', async () => {
    const decision = await email.renderEmail('applicant_decision', sampleData(TEMPLATES_BY_KEY.get('applicant_decision')));
    assert.match(decision.line, /sent even if you stopped other emails/);
    const invite = await email.renderEmail('staff_invite', sampleData(TEMPLATES_BY_KEY.get('staff_invite')));
    assert.match(invite.line, /security email for SRCA staff and can’t be turned off/);
  });

  test('a staff alert to the team inbox links to Settings → Organization, never to an off link', async () => {
    const ses = fakeSes();
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client });
    await email.sendEmail({ to: 'team-inbox@srca-mail-test.org', templateKey: 'inquiry_notification', data: sampleData(TEMPLATES_BY_KEY.get('inquiry_notification')) });
    const text = ses.sent[0].Content.Simple.Body.Text.Data;
    assert.match(text, /This alert went to SRCA’s team inbox/);
    assert.match(text, /\/admin\/settings\/organization/);
    assert.doesNotMatch(text, /\/unsubscribe\//);
  });

  test('a CMS line saved without {unsubscribe_link} still gets the link and the headers', async () => {
    await publish(UNSUBSCRIBE_LINES.automatic, 'Had enough? We understand.');
    try {
      const ses = fakeSes();
      email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client });
      await email.sendEmail({ to: 'lost-token@srca-mail-test.org', templateKey: 'inquiry_auto_reply', data: sampleData(TEMPLATES_BY_KEY.get('inquiry_auto_reply')) });
      const input = ses.sent[0];
      const text = input.Content.Simple.Body.Text.Data;
      const m = UNSUB.exec(text);
      assert.ok(m, 'the link is added back');
      assert.match(text, new RegExp(`Had enough\\? We understand\\. ${m[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      assert.ok(input.Content.Simple.Body.Html.Data.includes(`<a href="${m[0]}">`));
      assert.equal(headerMap(input)['List-Unsubscribe'], `<${m[0]}>`);
    } finally {
      await publish(UNSUBSCRIBE_LINES.automatic, lineDefault('automatic'));
    }
  });

  test('the mailto part of List-Unsubscribe only with MAIL_REPLY_TO set', async () => {
    const ses = fakeSes();
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client, replyTo: 'contact@solomonriseandcare.org' });
    await email.sendEmail({ to: 'mailto-yes@srca-mail-test.org', templateKey: 'quarterly_report', data: sampleData(TEMPLATES_BY_KEY.get('quarterly_report')) });
    assert.match(headerMap(ses.sent[0])['List-Unsubscribe'], /^<https?:\/\/[^>]+\/unsubscribe\/[A-Za-z0-9_-]+>, <mailto:contact@solomonriseandcare\.org\?subject=unsubscribe>$/);
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client, replyTo: null });
    await email.sendEmail({ to: 'mailto-no@srca-mail-test.org', templateKey: 'quarterly_report', data: sampleData(TEMPLATES_BY_KEY.get('quarterly_report')) });
    assert.doesNotMatch(headerMap(ses.sent[1])['List-Unsubscribe'], /mailto/);
  });

  test('the link carries no readable address or email hash, and is at most 256 characters', async () => {
    const address = 'Readable.Person@srca-mail-test.org';
    const token = links.makePublicToken({ email: address, category: 'news' });
    const url = links.unsubscribeUrl(token);
    const hash = links.emailHash(address);
    assert.ok(token.length <= links.MAX_TOKEN_LENGTH);
    for (const s of [url, Buffer.from(token, 'base64url').toString('latin1'), Buffer.from(token, 'base64url').toString('hex')]) {
      assert.ok(!s.toLowerCase().includes('readable.person'), 'no address');
      assert.ok(!s.includes(hash) && !s.includes(hash.slice(0, 16)), 'no hash');
    }
    assert.equal(links.readToken(token).emailHash, hash);
    assert.notEqual(links.makePublicToken({ email: address, category: 'news' }), token, 'a fresh random IV each time');
  });
});

describe('for the quarterly report (email/report’s requests)', () => {
  test('a multiline value’s blank lines become paragraphs in the HTML copy; text unchanged', async () => {
    const out = await email.renderEmail('quarterly_report', { name: 'Ana', subject: 'S', report: 'First part.\n\nSecond part,\nsame paragraph.', website_link: 'https://solomonriseandcare.org' });
    assert.match(out.html, /<p>First part\.<\/p>\s*<p>Second part,<br>same paragraph\.<\/p>/);
    assert.match(out.text, /First part\.\n\nSecond part,\nsame paragraph\./);
  });

  test('isReservedAddress tells example addresses apart', () => {
    assert.equal(email.isReservedAddress('a@example.org'), true);
    assert.equal(email.isReservedAddress('a@school.test'), true);
    assert.equal(email.isReservedAddress('a@solomonriseandcare.org'), false);
  });
});

// A stop is stored as a hash of the address (email_suppressions), never the address,
// and matched without case. "all" stops the optional categories only; emails a person
// needs (decisions, invites, security alerts, a staff reply) still go.
describe('the suppression list (D5)', () => {
  test('a suppressed address gets status suppressed, an email_log row and no send', async () => {
    const to = 'stopped-news@srca-mail-test.org';
    await suppress.suppress(db, { emailHash: links.emailHash(to), category: 'news', source: 'link' });
    const ses = fakeSes();
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client });
    const res = await email.sendEmail({ to: to.toUpperCase(), templateKey: 'quarterly_report', data: sampleData(TEMPLATES_BY_KEY.get('quarterly_report')), related: { type: 'quarterly_report', id: 9 } });
    assert.equal(res.status, 'suppressed');
    assert.equal(ses.sent.length, 0);
    const row = await db('email_log').where({ id: res.id }).first();
    assert.equal(row.status, 'suppressed');
    // news only: automatic emails still go
    assert.equal((await email.sendEmail({ to, templateKey: 'inquiry_auto_reply', data: sampleData(TEMPLATES_BY_KEY.get('inquiry_auto_reply')) })).status, 'sent');
  });

  test('“all” stops news, project updates and automatic emails, never service, account, staff or a typed reply', async () => {
    const to = 'stopped-all@srca-mail-test.org';
    await suppress.suppress(db, { emailHash: links.emailHash(to), category: 'all', source: 'one_click' });
    const ses = fakeSes();
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client });
    const status = async (key, extra = {}) => (await email.sendEmail({ to, templateKey: key, data: sampleData(TEMPLATES_BY_KEY.get(key)), ...extra })).status;
    assert.equal(await status('quarterly_report'), 'suppressed');
    assert.equal(await status('project_update', { unsubscribe: { projectId: 4 } }), 'suppressed');
    assert.equal(await status('inquiry_auto_reply'), 'suppressed');
    assert.equal(await status('applicant_decision'), 'sent', 'an all stop does not block applicant_decision');
    assert.equal(await status('milestone_report_due'), 'sent');
    assert.equal(await status('staff_invite'), 'sent');
    assert.equal(await status('sign_in_alert'), 'sent');
    assert.equal(await status('crm_reply'), 'sent');
  });

  test('a project stop covers that project only; a project_updates stop without a project covers every one', async () => {
    const to = 'one-project@srca-mail-test.org';
    const [p1, p2] = (await db('projects').orderBy('id').limit(2).pluck('id')).map(Number);
    await suppress.suppress(db, { emailHash: links.emailHash(to), category: 'project_updates', projectId: p1, source: 'link' });
    assert.equal(await suppress.isSuppressed({ email: to, category: 'project_updates', projectId: p1 }), true);
    assert.equal(await suppress.isSuppressed({ email: to, category: 'project_updates', projectId: p2 }), false);
    await suppress.suppress(db, { emailHash: links.emailHash(to), category: 'project_updates', source: 'link' });
    assert.equal(await suppress.isSuppressed({ email: to, category: 'project_updates', projectId: p2 }), true);
    assert.equal(await suppress.isSuppressed({ email: to, category: 'news' }), false);
    // A second identical stop changes nothing.
    const again = await suppress.suppress(db, { emailHash: links.emailHash(to), category: 'project_updates', source: 'staff' });
    assert.equal(again.created, false);
  });
});

// Before SES is out of its sandbox or MAIL_FROM is set, sends are "held" (logged with a
// reason) rather than thrown, so a public form or a job never fails because email is
// not ready. Only errors that mean "not ready" are held; others are real failures.
describe('mail not ready (house rule 19, call 32)', () => {
  test('MAIL_FROM blank: held and logged, in either mode, never thrown', async () => {
    for (const mode of ['log', 'ses']) {
      const ses = fakeSes();
      email.setEmailTransportForTests({ mode, sesClient: ses.client, from: '' });
      const res = await email.sendEmail({ to: `held-${mode}@srca-mail-test.org`, templateKey: 'inquiry_auto_reply', data: sampleData(TEMPLATES_BY_KEY.get('inquiry_auto_reply')) });
      assert.equal(res.status, 'held', mode);
      assert.equal(res.reason, 'mail_from_blank', `${mode}: the reason a job reads`);
      assert.equal(ses.sent.length, 0);
      assert.equal((await db('email_log').where({ id: res.id }).first()).status, 'held');
    }
    assert.equal((email.setEmailTransportForTests({ mode: 'log', from: '' }), email.mailFromReady()), false);
    email.setEmailTransportForTests({ mode: 'log' });
    assert.equal(email.mailFromReady(), true);
  });

  for (const name of ['MessageRejected', 'AccountSendingPausedException', 'SendingPausedException']) {
    test(`SES ${name}: held, not failed`, async () => {
      const ses = fakeSes({ name, message: 'Email address is not verified. The following identities failed the check: someone@srca-mail-test.org' });
      email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client });
      const res = await email.sendEmail({ to: `ses-${name}@srca-mail-test.org`, templateKey: 'crm_reply', data: sampleData(TEMPLATES_BY_KEY.get('crm_reply')) });
      assert.equal(res.status, 'held');
      assert.equal(res.reason, name, 'the SES error’s name, so a job can tell one refused message from a paused account');
      assert.equal(ses.sent.length, 1, 'not retried without the logo: mail is not ready');
      assert.equal((await db('email_log').where({ id: res.id }).first()).status, 'held');
    });
  }

  test('any other SES error is still a failure', async () => {
    const ses = fakeSes({ name: 'TooManyRequestsException' });
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client });
    const res = await email.sendEmail({ to: 'throttled@srca-mail-test.org', templateKey: 'staff_invite', data: sampleData(TEMPLATES_BY_KEY.get('staff_invite')) });
    assert.equal(res.status, 'failed');
  });
});

// Caps stop a bug or a stolen session from flooding anyone: three security alerts an
// hour about one account, three project updates a day to one address. Suppressed and
// held sends use none of the allowance. Caps are off by default in tests and switched
// on per test with setEmailCapsForTests(true).
describe('caps (R11)', () => {
  beforeEach(() => caps.setEmailCapsForTests(true));

  test('a security alert’s fourth email in an hour about one account is capped; never suppressed', async () => {
    const to = 'locked-out@srca-mail-test.org';
    await suppress.suppress(db, { emailHash: links.emailHash(to), category: 'all', source: 'link' });
    const related = { type: 'user', id: 4242 };
    const data = sampleData(TEMPLATES_BY_KEY.get('lockout_alert'));
    const statuses = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await email.sendEmail({ to, templateKey: i % 2 ? 'wrong_code_alert' : 'lockout_alert', data, related })).status);
    assert.deepEqual(statuses, ['logged', 'logged', 'logged', 'capped']);
    // The admins' copies about the same account count on their own.
    const admin = await email.sendEmail({ to: 'an-admin@srca-mail-test.org', templateKey: 'lockout_alert_admin', data: sampleData(TEMPLATES_BY_KEY.get('lockout_alert_admin')), related });
    assert.equal(admin.status, 'logged');
    caps.setEmailCapsForTests(false);
  });

  test('project updates: 3 a day to one address; suppressed and held sends use up nothing', async () => {
    const to = 'busy-follower@srca-mail-test.org';
    const data = sampleData(TEMPLATES_BY_KEY.get('project_update'));
    email.setEmailTransportForTests({ mode: 'log', from: '' });
    assert.equal((await email.sendEmail({ to, templateKey: 'project_update', data })).status, 'held');
    email.setEmailTransportForTests({ mode: 'log' });
    const statuses = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await email.sendEmail({ to, templateKey: 'project_update', data, unsubscribe: { projectId: i + 1 } })).status);
    assert.deepEqual(statuses, ['logged', 'logged', 'logged', 'capped']);
    // "A day" is 20 hours: shorter than the 24 hours between two evening runs, so one
    // run's sends never count in the next (project-updates.test.js runs it twice).
    assert.deepEqual(caps.EMAIL_CAPS.project_update, { perAddress: { max: 3, hours: 20 }, overall: { max: 200, hours: 1 } });
    assert.ok(caps.EMAIL_CAPS.project_update.perAddress.hours < 24, 'shorter than the time between two runs');
    assert.ok(caps.EMAIL_CAPS.quarterly_report.daily.max <= 25_000, 'leaves half of a 50,000 day for account mail');
    caps.setEmailCapsForTests(false);
  });
});
