// Inquiries → Automatic emails (brief 2.5) and the email signature:
//   - the signature is added to EVERY email (text and HTML); {name} is the signed-in
//     admin on a reply and "The SRCA team" on automatic emails; the template's own
//     {name} (the recipient) is untouched; addresses in it become links in HTML only;
//     the logo is an inline attachment (cid:) when on, and SES refusing it sends again
//     without; Reply-To and the From name come from the environment;
//   - the tab: the signature (admins), every email's wording on its own screen (saved
//     and in use at once; crm.view + website.publish, design D4), viewers read only. The
//     reply settings moved to Settings → Organization (final polish R8; their tests are in
//     inbox-archive-insights.test.js);
//   - the 15-minute entries email and the Monday summary.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in an admin (named, so the signature's {name} can be
// checked), a Website editor and a viewer with signedInCookie(). setSignature() writes
// the signature settings directly. The SES tests install a stand-in SES client that
// records each message, or refuses one with the logo attached, so nothing is sent.
// Why it matters: these are the words strangers and donors receive from SRCA. The
// signature must be on every email, a reply must be signed by the person who wrote it,
// and a template edit must be checked for missing tokens (a removed {link} would send an
// email with no way to act on it).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const email = await import('../../src/services/email.js');
const notify = await import('../../src/services/notify.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');
const { default: config } = await import('../../src/config.js');
const { templates } = await import('../../src/content/pages/emails.js');
const { clearCache: clearContentCache } = await import('../../src/services/cms.js');

let seq = 0;
// A signed-in staff member plus their CSRF token, read from the session API.
async function session(roles, displayName = `Emails ${roles[0]} ${++seq}`) {
  const { id, cookie } = await signedInCookie(roles, { displayName });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

let admin;
let editor;
let viewer;
before(async () => {
  admin = await session(['admin'], 'Sione Admin');
  editor = await session(['editor']);
  viewer = await session(['viewer']);
});
after(() => email.setEmailTransportForTests());

// Set the signature and its logo switch directly, and clear the settings cache.
async function setSignature(text, logo = true) {
  await db('settings').insert({ key: 'email_signature', value: JSON.stringify(text) }).onConflict('key').merge();
  await db('settings').insert({ key: 'email_signature_logo', value: JSON.stringify(logo) }).onConflict('key').merge();
  clearSettingsCache();
}

// The signature is added by the email service itself, so no template can forget it.
// after() puts back the default signature for the later describes.
describe('the signature on every email', () => {
  after(() => setSignature(email.DEFAULT_SIGNATURE, true));

  test('a reply is signed with the sender’s name; the recipient’s {name} is untouched', async () => {
    await setSignature(email.DEFAULT_SIGNATURE, true);
    const out = await email.renderEmail('crm_reply', { name: 'Grace', message: 'We would love to.' }, undefined, { signer: 'Sione Admin' });
    assert.match(out.text, /^Hello Grace,/);
    assert.match(out.text, /We would love to\.\n\nSione Admin\nSolomon Rise & Care Association/);
    assert.doesNotMatch(out.text, /The SRCA team/);
    assert.match(out.html, /Sione Admin/);
    assert.equal(out.logo, true);
    assert.match(out.html, /<img src="cid:srca-logo"/);
  });

  test('every automatic email is signed "The SRCA team"', async () => {
    for (const t of templates) {
      const data = Object.fromEntries(Object.keys(t.tokens).map((k) => [k, t.tokens[k].url ? 'https://solomonriseandcare.org/x' : 'x']));
      const out = await email.renderEmail(t.key, data);
      assert.match(out.text, /The SRCA team\nSolomon Rise & Care Association/, `${t.key} text`);
      assert.match(out.html, /The SRCA team/, `${t.key} html`);
    }
  });

  test('web and email addresses in the signature are links in HTML, plain in text; a name is never linked', async () => {
    await setSignature('{name}\nhttps://solomonriseandcare.org\ncontact@solomonriseandcare.org', false);
    const out = await email.renderEmail('crm_reply', { name: 'G', message: 'Hi' }, undefined, { signer: 'evil@example.org' });
    const doc = parse(out.html);
    const hrefs = doc.querySelectorAll('.email__signature a').map((a) => a.getAttribute('href'));
    assert.deepEqual(hrefs, ['https://solomonriseandcare.org', 'mailto:contact@solomonriseandcare.org']);
    assert.match(out.text, /evil@example\.org\nhttps:\/\/solomonriseandcare\.org/);
    assert.equal(out.logo, false);
    assert.doesNotMatch(out.html, /cid:srca-logo/);
  });

  test('an empty signature adds nothing', async () => {
    await setSignature('', true);
    const out = await email.renderEmail('inquiry_auto_reply', { name: 'G' });
    assert.doesNotMatch(out.text, /SRCA team/);
    assert.match(out.text, /\n\n--\n/);
    assert.equal(parse(out.html).querySelector('.email__signature'), null);
  });

  test('SES: the logo goes as one inline attachment; a 4xx with it sends again without; Reply-To set', async () => {
    await setSignature(email.DEFAULT_SIGNATURE, true);
    const sent = [];
    let refuse = true;
    email.setEmailTransportForTests({
      mode: 'ses',
      sesClient: {
        send: async (cmd) => {
          sent.push(cmd.input);
          if (refuse && cmd.input.Content.Simple.Attachments) throw Object.assign(new Error('Attachments not allowed'), { name: 'BadRequestException', $metadata: { httpStatusCode: 400 } });
          return { MessageId: `ok-${sent.length}` };
        },
      },
    });
    const replyTo = config.email.replyTo;
    try {
      const out = await email.sendEmail({ to: 'person@srca-people.net', templateKey: 'inquiry_auto_reply', data: { name: 'P' } });
      assert.equal(out.status, 'sent');
      assert.match(out.error, /Sent without the logo/);
      assert.equal(sent.length, 2);
      const [withLogo, without] = sent;
      assert.equal(withLogo.Content.Simple.Attachments.length, 1);
      assert.equal(withLogo.Content.Simple.Attachments[0].ContentDisposition, 'INLINE');
      assert.equal(withLogo.Content.Simple.Attachments[0].ContentId, 'srca-logo');
      assert.equal(without.Content.Simple.Attachments, undefined);
      assert.doesNotMatch(without.Content.Simple.Body.Html.Data, /cid:srca-logo/);
      if (replyTo) assert.deepEqual(withLogo.ReplyToAddresses, [replyTo]);
      refuse = false;
      sent.length = 0;
      await email.sendEmail({ to: 'person@srca-people.net', templateKey: 'inquiry_auto_reply', data: { name: 'P' } });
      assert.equal(sent.length, 1);
    } finally {
      email.setEmailTransportForTests();
    }
  });

  test('the From address takes MAIL_FROM_NAME only when MAIL_FROM is a bare address', () => {
    const from = email.fromAddress();
    if (config.email.fromName && !/[<>]/.test(config.email.from)) assert.equal(from, `"${config.email.fromName}" <${config.email.from}>`);
    else assert.equal(from, config.email.from);
  });
});

// The Automatic emails tab: everyone with crm.view reads it; saving needs
// website.publish too (D4), and a save that would break a token is held with a message.
describe('Automatic emails tab', () => {
  test('everyone reads it; viewers get no forms; the list holds every email and the footer', async () => {
    const res = await page(viewer, '/admin/inquiries/emails').expect(200);
    const doc = parse(res.text);
    assert.equal(doc.querySelectorAll('main form[method="post"]').length, 0);
    const links = doc.querySelectorAll('.inq-email-list a').map((a) => a.getAttribute('href'));
    for (const t of templates) assert.ok(links.includes(`/admin/inquiries/emails/${t.key}`), t.key);
    assert.ok(links.includes('/admin/inquiries/emails/common'));
    assert.match(doc.querySelector('#email-sender').text, /contact@solomonriseandcare\.org|@/);
    assert.equal(doc.querySelector('#reply-settings'), null, 'the reply settings moved to Settings → Organization (R8)');
  });

  test('the reply settings left this page (R8): their old address answers 404, the screen has no form for them', async () => {
    await form(admin, '/admin/inquiries/emails/settings', { autoReply: 'on', replyWithin: '7' }).expect(404);
    await form(viewer, '/admin/inquiries/emails/settings', { replyWithin: '5' }).expect(403);
    const doc = parse((await page(admin, '/admin/inquiries/emails').expect(200)).text);
    assert.equal(doc.querySelectorAll('input[name="replyWithin"], input[name="autoReply"]').length, 0);
    assert.ok(doc.querySelector('a[href="/admin/settings/organization"]'), 'the page says where they are now');
  });

  test('the signature saves normalised, refuses 601 characters; the preview names the admin and shows the logo only when on', async () => {
    await form(admin, '/admin/inquiries/emails/signature', { signature: '{name}  \r\nSRCA\r\n', logo: 'on' }).expect(303);
    clearSettingsCache();
    assert.equal((await db('settings').where({ key: 'email_signature' }).first()).value, '{name}\nSRCA');
    let doc = parse((await page(admin, '/admin/inquiries/emails').expect(200)).text);
    assert.match(doc.querySelector('#sig-preview-text').text, /Sione Admin\nSRCA/);
    assert.equal(doc.querySelector('#sig-preview-logo').getAttribute('hidden'), undefined);
    await form(admin, '/admin/inquiries/emails/signature', { signature: '{name}\nSRCA' }).expect(303);
    clearSettingsCache();
    doc = parse((await page(admin, '/admin/inquiries/emails').expect(200)).text);
    assert.notEqual(doc.querySelector('#sig-preview-logo').getAttribute('hidden'), undefined);
    const long = await form(admin, '/admin/inquiries/emails/signature', { signature: 'x'.repeat(601) }).expect(422);
    assert.match(long.text, /under 600 characters/);
    await form(editor, '/admin/inquiries/emails/signature', { signature: 'x' }).expect(403);
    await setSignature(email.DEFAULT_SIGNATURE, true);
  });

  test('editing an email publishes at once; token problems hold the save; preview saves nothing; restore', async () => {
    const key = 'emails.inquiry_auto_reply.subject';
    const url = '/admin/inquiries/emails/inquiry_auto_reply';
    const res = await page(admin, url).expect(200);
    const doc = parse(res.text);
    const body = doc.querySelector('textarea[name="emails.inquiry_auto_reply.body"]').text;
    const seen = doc.querySelector(`input[name="seen.${key}"]`).getAttribute('value');

    await form(admin, url, { [key]: 'Previewed only', 'emails.inquiry_auto_reply.body': body, action: 'preview' }).expect(200);
    assert.notEqual((await email.getTemplateText('inquiry_auto_reply')).subject, 'Previewed only');

    await form(admin, url, { [key]: 'Thanks from SRCA', 'emails.inquiry_auto_reply.body': body, [`seen.${key}`]: seen, action: 'save' }).expect(303).expect('Location', `${url}#email-saved`);
    clearContentCache();
    assert.equal((await email.getTemplateText('inquiry_auto_reply')).subject, 'Thanks from SRCA', 'in use at once');
    const block = await db('content_blocks').where({ key }).first();
    assert.ok(block.draft_version_id === null || block.draft_version_id === block.published_version_id, 'no unpublished draft left behind');

    const held = await form(admin, url, { [key]: 'Hello {Name}', 'emails.inquiry_auto_reply.body': body, action: 'save' }).expect(422);
    assert.match(held.text, /\{Name\} is not something this email can fill in/);
    assert.ok(parse(held.text).querySelector('#accept-tokens'));
    await form(admin, url, { [key]: 'Hello {Name}', 'emails.inquiry_auto_reply.body': body, action: 'save', accept_tokens: '1' }).expect(303);

    const versions = await db('content_versions as v').join('content_blocks as b', 'b.id', 'v.block_id').where('b.key', key).orderBy('v.version_no').select('v.id', 'v.version_no', 'v.text_value');
    const first = versions[0];
    await form(admin, `${url}/restore`, { versionId: String(first.id) }).expect(303);
    clearContentCache();
    assert.equal((await email.getTemplateText('inquiry_auto_reply')).subject, first.text_value);

    await form(viewer, url, { [key]: 'x', action: 'save' }).expect(403);
    await page(admin, '/admin/inquiries/emails/not_an_email').expect(404);
  });

  test('a removed {link} holds the save too', async () => {
    const url = '/admin/inquiries/emails/staff_invite';
    const res = await form(admin, url, { 'emails.staff_invite.body': 'Hello, you are invited.', action: 'save' }).expect(422);
    assert.match(res.text, /no longer includes \{link\}/);
  });
});

// The batched staff emails: new entries at most once per 15-minute slot and the Monday
// summary once a week, each never sent twice for the same period.
describe('the batched staff emails', () => {
  test('entries to review: one email per 15-minute slot, never twice', async () => {
    const now = new Date();
    const step = 15 * 60_000;
    const slotStart = new Date(Math.floor(now.getTime() / step) * step - step);
    const report = await db('field_reports').where({ status: 'pending_review' }).whereNot('entry_type', 'story').first('id');
    if (!report) return; // the seed has no waiting entry to move into the slot
    await db('field_reports').where({ id: report.id }).update({ received_at: new Date(slotStart.getTime() + 60_000) });
    const first = await notify.sendEntriesNotice({ now });
    assert.ok(first.count >= 1);
    assert.ok(first.sent >= 1, 'admins get it by default');
    const again = await notify.sendEntriesNotice({ now });
    assert.equal(again.sent, 0);
    assert.equal(again.skipped, first.sent);
    const later = await notify.sendEntriesNotice({ now: new Date(now.getTime() + 2 * step) });
    assert.equal(later.count, 0, 'an entry outside the slot is not counted');
  });

  test('the Monday summary: by role, never naming who wrote in, sent once a week', async () => {
    const summary = await notify.buildWeeklySummary();
    for (const r of summary.recipients) {
      assert.doesNotMatch(r.data.summary, /@/, 'no addresses');
      assert.ok(r.counts.inquiriesWaiting + r.counts.entries + r.counts.fieldHelp + r.counts.applications + r.counts.checkins > 0, 'nothing waiting → no email');
    }
    const first = await notify.sendWeeklySummary();
    const second = await notify.sendWeeklySummary();
    assert.equal(second.sent, 0);
    assert.equal(second.skipped, first.sent);
  });
});
