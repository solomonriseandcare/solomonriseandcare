// Email service (§13): templates come from the CMS registry with their published
// wording, tokens are filled safely, EMAIL_MODE=log records without sending, the SES
// path records 'sent' or 'failed', and a delivery failure never throws.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). Templates are read from the CMS registry and their published wording
// from the database; publish() changes wording the way the CMS does, to prove a send
// uses what the owner published. Sending is tested with fakeSes(): a stand-in SES client
// whose answer each test chooses (a message id, an error, a MessageRejected), installed
// with setEmailTransportForTests(); nothing is really sent.
// Why it matters: every automatic email SRCA sends goes through this one service. Its
// words must be the owner's (§8.1), values typed by strangers must never add links or
// lines to an email, and a failed send must be recorded without crashing the request
// that caused it.

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp();
const email = await import('../../src/services/email.js');
const { REGISTRY_BY_KEY } = await import('../../src/content/registry.js');
const { templates } = await import('../../src/content/pages/emails.js');
const { clearCache } = await import('../../src/services/cms.js');

after(() => email.setEmailTransportForTests());

// Every template the app sends, by the keys the rest of the app sends with: the nine
// §13 lists, the CRM's reply wrapper (§9.4 "Reply by email: pick a template"), which is
// edited the same way, and those added since (each group marked below).
const SECTION_13 = [
  'inquiry_auto_reply',
  'inquiry_notification',
  'overdue_digest',
  'staff_invite',
  'applicant_confirmation',
  // Added with submissions of finished work (team request, 2026-12-01).
  'submission_confirmation',
  'applicant_decision',
  'milestone_report_due',
  'progress_report_reviewed',
  'portal_link',
  'crm_reply',
  // Admin and field app redesign (2026-12): staff alerts and the field app help reply.
  'field_help_notification',
  'field_help_reply',
  'entries_to_review',
  'application_notification',
  // Verification item 7: an account reached the wrong-password ceiling.
  'sign_in_alert',
  // Final polish: R27's security alerts, R12's project updates, R14's quarterly report.
  'lockout_alert',
  'lockout_alert_admin',
  'wrong_code_alert',
  'wrong_code_alert_admin',
  'project_update',
  'quarterly_report',
];

/** Publish new words for a CMS key the way the CMS does: a version, the pointer, a cache clear. */
async function publish(key, textValue) {
  const decl = REGISTRY_BY_KEY.get(key);
  let block = await db('content_blocks').where({ key }).first();
  if (!block) {
    [block] = await db('content_blocks')
      .insert({ key, page: decl.page, section: decl.section, label: decl.label, block_type: decl.type })
      .returning('*');
  }
  const { max } = await db('content_versions').where({ block_id: block.id }).max('version_no as max').first();
  const [v] = await db('content_versions')
    .insert({ block_id: block.id, version_no: (max ?? 0) + 1, text_value: textValue })
    .returning('id');
  await db('content_blocks').where({ id: block.id }).update({ published_version_id: v.id });
  clearCache(); // as the CMS's own publish does, so the next email reads the new words
}

// A stand-in SES client: records each command's input in calls and answers with what
// behaviour(input) returns (or throws).
function fakeSes(behaviour) {
  const calls = [];
  return {
    calls,
    client: {
      async send(cmd) {
        calls.push(cmd.input);
        return behaviour(cmd.input);
      },
    },
  };
}

// Every template in the list above exists in the registry with an editable subject and
// message, and renders with every token filled.
describe('templates', () => {
  test('every §13 template has an editable subject and message in the registry', () => {
    assert.deepEqual(templates.map((t) => t.key).sort(), [...SECTION_13].sort());
    for (const key of SECTION_13) {
      for (const part of ['subject', 'body']) {
        const block = REGISTRY_BY_KEY.get(`emails.${key}.${part}`);
        assert.ok(block, `emails.${key}.${part} is declared`);
        assert.equal(block.page, 'Emails');
        assert.equal(block.required, true);
        assert.match(block.help, /You can use/);
      }
    }
    assert.ok(REGISTRY_BY_KEY.get('emails.common.footer'));
  });

  test('every template renders with all its tokens filled and none left over', async () => {
    for (const t of templates) {
      const data = Object.fromEntries(
        Object.entries(t.tokens).map(([name, d]) => [name, d.url ? `https://solomonriseandcare.org/x/${name}` : `V_${name}`]),
      );
      const out = await email.renderEmail(t.key, data);
      for (const name of Object.keys(t.tokens)) {
        assert.ok(!out.subject.includes(`{${name}}`) && !out.text.includes(`{${name}}`), `${t.key}: {${name}} filled`);
      }
      assert.ok(out.subject.length > 0 && !/[\r\n]/.test(out.subject), `${t.key}: one-line subject`);
      assert.match(out.text, /Solomon Rise & Care Association/, `${t.key}: footer in text`);
      assert.match(out.html, /^<!doctype html>/i);
      assert.doesNotMatch(out.html, /\sstyle="/, 'no style attributes');
      assert.doesNotMatch(out.html, /<img(?! src="cid:srca-logo")|<script|https?:\/\/(?!solomonriseandcare\.org)/i, 'nothing loads from elsewhere (the logo is an inline attachment)');
    }
  });

  test('the redesign templates: default words, and staff alerts never copy what someone wrote', async () => {
    const link = 'https://solomonriseandcare.org/admin/x';
    const help = await email.renderEmail('field_help_notification', { name: 'Mere Field', link });
    assert.equal(help.subject, 'Field app help: a message from Mere Field');
    assert.match(help.text, /^Hello,\n\nMere Field sent a message from Contact us in Rise On The Go\./);
    assert.match(help.text, /For privacy, the message itself is not copied into this email\./);
    assert.match(help.html, /<a href="https:\/\/solomonriseandcare\.org\/admin\/x">/);

    const reply = await email.renderEmail('field_help_reply', { name: 'Mere', message: 'Thank you.\nWe fixed it.' });
    assert.equal(reply.subject, 'Your message to SRCA');
    assert.match(reply.text, /^Hello Mere,\n\nThank you\.\nWe fixed it\./);

    const entries = await email.renderEmail('entries_to_review', { count: 3, link });
    assert.equal(entries.subject, 'Field entries to review: 3');
    assert.match(entries.text, /New field entries are waiting for review: 3\./);

    const app = await email.renderEmail('application_notification', { problem: 'Clean water', kind_label: 'application', link });
    assert.equal(app.subject, 'New university application: Clean water');
    assert.match(app.text, /A university team sent a new application for “Clean water”\./);
    assert.match(app.text, /the team's details are not copied/);
  });

  test('unknown template keys are a programming error', async () => {
    await assert.rejects(email.renderEmail('no_such_template', {}), /Unknown email template/);
    await assert.rejects(email.sendEmail({ to: 'a@solomonriseandcare.org', templateKey: 'nope' }));
  });
});

// renderEmail fills tokens safely: HTML is escaped, a value can't add a line or a link,
// and only a real web address becomes a link.
describe('renderEmail', () => {
  const data = {
    inviter: 'Ana <b>Bold</b> & Co',
    roles: 'Editor, Field staff',
    link: 'https://solomonriseandcare.org/invite/abc123',
    expires: '7 December 2026',
  };

  test('fills tokens in the subject, plain text and HTML', async () => {
    const out = await email.renderEmail('staff_invite', data);
    assert.equal(out.subject, "You're invited to the SRCA staff site");
    assert.match(out.text, /Ana <b>Bold<\/b> & Co has invited you/);
    assert.match(out.text, /https:\/\/solomonriseandcare\.org\/invite\/abc123/);
    assert.match(out.text, /until 7 December 2026/);
    assert.match(out.html, /<a href="https:\/\/solomonriseandcare\.org\/invite\/abc123">/);
  });

  test('values are escaped in HTML and cannot add lines or links', async () => {
    const out = await email.renderEmail('staff_invite', { ...data, inviter: 'Eve\nhttps://evil.example/phish <script>' });
    assert.doesNotMatch(out.html, /<b>|<script>/);
    assert.match(out.html, /Eve https:\/\/evil\.example\/phish &lt;script&gt;/);
    assert.doesNotMatch(out.html, /href="https:\/\/evil/, 'a typed address is never linked');
    assert.match(out.text, /Eve https:\/\/evil\.example\/phish <script> has invited/, 'line breaks collapsed');
  });

  test('a url token that is not a web address is shown as text, not linked', async () => {
    const out = await email.renderEmail('staff_invite', { ...data, link: 'javascript:alert(1)' });
    assert.doesNotMatch(out.html, /href="javascript/);
  });

  test('multi-line tokens keep their lines; blank lines make paragraphs', async () => {
    const out = await email.renderEmail('overdue_digest', {
      name: 'Sam',
      summary: '2 inquiries waiting\n1 check-in overdue',
      link: 'https://solomonriseandcare.org/admin',
    });
    assert.match(out.text, /2 inquiries waiting\n1 check-in overdue/);
    assert.match(out.html, /2 inquiries waiting<br>1 check-in overdue/);
    assert.ok((out.html.match(/<p>/g) ?? []).length >= 4);
  });

  test('uses the published wording from the CMS, and the subject stays one line', async () => {
    await publish('emails.portal_link.subject', 'Your link,\n{name}');
    await publish('emails.portal_link.body', 'Kia ora {name}.\n\nVisit https://solomonriseandcare.org/help. Link: {link}\n\n{unknown} stays');
    const out = await email.renderEmail('portal_link', { name: 'Tia', link: 'https://solomonriseandcare.org/portal/t' });
    assert.equal(out.subject, 'Your link, Tia');
    assert.match(out.text, /^Kia ora Tia\./);
    assert.match(out.html, /<a href="https:\/\/solomonriseandcare\.org\/help">https:\/\/solomonriseandcare\.org\/help<\/a>\./, 'typed address linked without the full stop');
    assert.match(out.text, /\{unknown\} stays/, 'braces that are not tokens are left alone');
  });
});

// sendEmail records every send in email_log: logged (EMAIL_MODE=log), sent, failed or
// held (mail not ready). A failure is recorded, never thrown, so the visitor's form
// still succeeds.
describe('sendEmail', () => {
  const invite = {
    to: 'new.person@solomonriseandcare.org',
    templateKey: 'staff_invite',
    data: { inviter: 'Ana', roles: 'Editor', link: 'https://solomonriseandcare.org/invite/t1', expires: 'soon' },
    related: { type: 'invite', id: 42 },
  };

  test('EMAIL_MODE=log records the email as logged and sends nothing', async () => {
    const ses = fakeSes(() => ({ MessageId: 'never' }));
    email.setEmailTransportForTests({ mode: 'log', sesClient: ses.client });
    const res = await email.sendEmail(invite);
    assert.equal(res.status, 'logged');
    assert.equal(ses.calls.length, 0);
    const row = await db('email_log').where({ id: res.id }).first();
    assert.equal(row.status, 'logged');
    assert.equal(row.to_email, invite.to);
    assert.equal(row.template_key, 'staff_invite');
    assert.equal(row.subject, "You're invited to the SRCA staff site");
    assert.equal(row.related_type, 'invite');
    assert.equal(row.related_id, '42');
  });

  test('EMAIL_MODE=ses sends through SES from MAIL_FROM and records the message id', async () => {
    const ses = fakeSes(() => ({ MessageId: 'ses-123' }));
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client });
    const res = await email.sendEmail(invite);
    assert.deepEqual([res.status, res.providerMessageId, res.error], ['sent', 'ses-123', null]);
    const input = ses.calls[0];
    // MAIL_FROM unset (tests/helpers/testDb.js): the default, from the team's own address.
    assert.equal(input.FromEmailAddress, 'SRCA <contact@solomonriseandcare.org>');
    assert.deepEqual(input.Destination.ToAddresses, [invite.to]);
    assert.equal(input.Content.Simple.Subject.Data, "You're invited to the SRCA staff site");
    assert.match(input.Content.Simple.Body.Text.Data, /invite\/t1/);
    assert.match(input.Content.Simple.Body.Html.Data, /<a href="https:\/\/solomonriseandcare\.org\/invite\/t1">/);
    const row = await db('email_log').where({ id: res.id }).first();
    assert.deepEqual([row.status, row.provider_message_id], ['sent', 'ses-123']);
  });

  test('an SES failure is recorded as failed and never thrown', async () => {
    const ses = fakeSes(() => {
      const err = new Error('Rate exceeded.');
      err.name = 'TooManyRequestsException';
      throw err;
    });
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client });
    const res = await email.sendEmail(invite);
    assert.equal(res.status, 'failed');
    assert.match(res.error, /TooManyRequestsException: Rate exceeded/);
    const row = await db('email_log').where({ id: res.id }).first();
    assert.equal(row.status, 'failed');
    assert.match(row.error, /Rate exceeded/);
  });

  test('SES refusing because mail is not ready (sandbox: MessageRejected) is held, not failed (final polish house rule 19)', async () => {
    const ses = fakeSes(() => {
      const err = new Error('Email address is not verified.');
      err.name = 'MessageRejected';
      throw err;
    });
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client });
    const res = await email.sendEmail(invite);
    assert.equal(res.status, 'held');
    assert.match(res.error, /MessageRejected: Email address is not verified/);
    const row = await db('email_log').where({ id: res.id }).first();
    assert.equal(row.status, 'held');
  });

  test('example addresses are never handed to SES (bounces hurt the sending reputation)', async () => {
    const ses = fakeSes(() => ({ MessageId: 'x' }));
    email.setEmailTransportForTests({ mode: 'ses', sesClient: ses.client });
    for (const to of ['donor@example.org', 'a@mail.example.com', 'b@school.test']) {
      const res = await email.sendEmail({ ...invite, to });
      assert.equal(res.status, 'logged', to);
    }
    assert.equal(ses.calls.length, 0);
  });

  test('a malformed call is rejected before anything is sent', async () => {
    email.setEmailTransportForTests({ mode: 'log' });
    await assert.rejects(email.sendEmail({ ...invite, to: 'not-an-email' }));
    await assert.rejects(email.sendEmail({ ...invite, surprise: true }));
    await assert.rejects(email.sendEmail({ ...invite, signer: 'x'.repeat(121) }));
  });

  test('a signer (who signs a reply) is accepted; automatic emails pass none', async () => {
    email.setEmailTransportForTests({ mode: 'log' });
    const signed = await email.sendEmail({ ...invite, signer: '  Ana Staff  ' });
    assert.equal(signed.status, 'logged');
    assert.equal((await email.sendEmail({ ...invite, signer: null })).status, 'logged');
  });
});
