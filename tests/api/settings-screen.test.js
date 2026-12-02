// Admin → Settings (§9.13) and Website → Navigation & footer, Brand and Emails (§8.6,
// §6.4, §13), plus the two admin Home cards they feed (§9.2, §8.8).
//
// What is proved here:
//  - Settings: admins only (§4); every value typed and range-checked, with the
//    message beside its field and nothing written on a refusal; each change audited
//    as settings.update with before and after (§15); switching field sign-in codes
//    off needs an explicit confirmation (§4 trade-off).
//  - Brand: the §6.4 accent rules (3:1 on both backgrounds, button words 4.5:1 with
//    the automatic dark/white switch), the refusal of colours that fail them, and
//    /brand.css serving the published colour (never a failing one); a logo uploaded
//    from the screen can be chosen and published at once (§6.4 "logo upload").
//  - Emails: unknown tokens and a dropped link are pointed out before anything is
//    saved, and a confirmed save goes ahead.
//  - The publishing rules shared with the page editor: drafts, publish, "Send for
//    approval" for editors while approval is required, stale forms, restore.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom } from '../helpers/auth.js';
import { makePng } from '../fixtures/make-fixtures.mjs';

const { request, agent, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const settings = await import('../../src/services/settings.js');
const versions = await import('../../src/services/versions.js');
const email = await import('../../src/services/email.js');
const shared = await import('../../public/js/admin/settings.js');
const brandCss = await import('../../src/routes/site/brand-css.js');

// server.js syncs the registry at boot; createApp() does not.
await cms.syncRegistry();

async function person(roles) {
  const user = await createUser({ roles });
  const a = agent();
  await signIn(a, user);
  return { user, a };
}

let admin;
let admin2;
let editor;
let viewer;
before(async () => {
  [admin, admin2, editor, viewer] = await Promise.all([person(['admin']), person(['admin']), person(['editor']), person(['viewer'])]);
});
after(async () => {
  settings.clearSettingsCache();
});

/** A urlencoded body with repeated names (business_days) the way a browser sends it. */
function encode(fields) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) for (const one of [v].flat()) p.append(k, one);
  return p.toString();
}

/** A form page: its CSRF token and the hidden "seen" stamps the server checks. */
async function formOf(a, path) {
  const page = await a.get(path).expect(200);
  const seen = Object.fromEntries([...page.text.matchAll(/name="(seen:[^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  return { html: page.text, csrf: csrfFrom(page.text), seen };
}

async function postForm(a, path, fields, { expect } = {}) {
  const { csrf, seen } = await formOf(a, path);
  const req = a.post(path).type('form').send(encode({ _csrf: csrf, ...seen, ...fields }));
  return expect ? req.expect(expect) : req;
}

const blockOf = (key) => db('content_blocks').where({ key }).first();
async function liveText(key) {
  const b = await blockOf(key);
  return (await db('content_versions').where({ id: b.published_version_id }).first())?.text_value;
}
async function draftText(key) {
  const b = await blockOf(key);
  return (await db('content_versions').where({ id: b.draft_version_id }).first())?.text_value;
}
const flashOf = (html) => /<p class="toast__text">([^<]*)<\/p>/.exec(html)?.[1];
const decode = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');

// ---------------------------------------------------------------------------------

describe('Settings (§9.13)', () => {
  const DEFAULT_FORM = {
    show_example_data: '1',
    require_publish_approval: '0',
    staff_time_zone: 'America/Denver',
    business_days: ['', '1', '2', '3', '4', '5'],
    inquiry_response_business_days: '5',
    auto_reply_enabled: '1',
    require_mfa_for_field: '0', // off by default (team decision, DECISIONS §44)
    field_photo_max_px: '1600',
    field_photo_quality: '0.7',
    field_wifi_only_default: '0',
    field_upcoming_days: '14',
    online_giving_link: '',
    notification_email: '',
  };
  const audits = (key) => db('audit_log').where({ action: 'settings.update', entity_id: key }).orderBy('id');

  test('only admins can open or change Settings (§4)', async () => {
    const res = await admin.a.get('/admin/settings').expect(200);
    for (const label of [
      'Show example data on the website',
      'Require approval before publishing',
      'Staff time zone',
      'Business days',
      'Inquiry response limit, in business days',
      'Send an automatic reply to each inquiry',
      'Require sign-in codes for field accounts',
      'Maximum photo size, in pixels along the longest side',
      'Photo quality',
      'Send photos on Wi-Fi only, unless field staff change it',
      'How far ahead to show upcoming check-ins, in days',
      'Online giving link',
      'Notification email',
    ]) {
      assert.ok(res.text.includes(label), `shows "${label}"`);
    }
    // The limits come from the service's own rules, so help and rule never drift apart.
    assert.match(res.text, /From 1 to 60\./);
    await editor.a.get('/admin/settings').expect(403);
    await viewer.a.get('/admin/settings').expect(403);
    const csrf = csrfFrom((await editor.a.get('/admin/website/emails').expect(200)).text);
    await editor.a.post('/admin/settings').type('form').send(encode({ _csrf: csrf, ...DEFAULT_FORM, auto_reply_enabled: '0' })).expect(403);
    assert.equal(await settings.getSetting('auto_reply_enabled'), true);
  });

  test('saves typed values and audits each change with its before and after (§15)', async () => {
    const res = await postForm(
      admin.a,
      '/admin/settings',
      { ...DEFAULT_FORM, inquiry_response_business_days: '7', business_days: ['', '1', '2', '3', '4'], online_giving_link: 'https://give.example.org/srca', auto_reply_enabled: '0' },
      { expect: 303 },
    );
    assert.equal(res.headers.location, '/admin/settings');
    settings.clearSettingsCache();
    const now = await settings.getSettings();
    assert.equal(now.inquiry_response_business_days, 7);
    assert.deepEqual(now.business_days, [1, 2, 3, 4]);
    assert.equal(now.online_giving_link, 'https://give.example.org/srca');
    assert.equal(now.auto_reply_enabled, false);
    assert.equal(now.field_upcoming_days, 14, 'untouched settings keep their value');

    const [row] = await audits('inquiry_response_business_days');
    assert.equal(row.actor_user_id, admin.user.id);
    assert.deepEqual(row.before, { inquiry_response_business_days: 5 });
    assert.deepEqual(row.after, { inquiry_response_business_days: 7 });
    assert.equal((await audits('business_days')).length, 1);
    assert.equal((await audits('field_upcoming_days')).length, 0, 'unchanged values are not audited');

    const page = await admin.a.get('/admin/settings').expect(200);
    assert.equal(flashOf(page.text), 'Settings saved.');
    assert.match(page.text, /Last changed [A-Z][a-z]{2} \d{1,2}, \d{4} by /);

    await postForm(admin.a, '/admin/settings', DEFAULT_FORM, { expect: 303 });
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('auto_reply_enabled'), true);
  });

  test('refuses bad values with a message beside each field, and writes nothing', async () => {
    const before = await db('audit_log').where({ action: 'settings.update' }).count({ n: '*' }).first();
    const res = await postForm(
      admin.a,
      '/admin/settings',
      {
        ...DEFAULT_FORM,
        online_giving_link: 'http://insecure.example.org/give',
        field_upcoming_days: '90',
        field_photo_quality: 'sharp',
        business_days: [''],
        staff_time_zone: 'Mars/Olympus_Mons',
        notification_email: 'not an email',
        // A valid change alongside: refused too, because the form is one save.
        inquiry_response_business_days: '9',
      },
      { expect: 422 },
    );
    const html = decode(res.text);
    assert.match(html, /Nothing was saved/);
    assert.match(html, /id="setting-online_giving_link-error">Enter a full web address starting with https:\/\/\./);
    assert.match(html, /id="setting-field_upcoming_days-error">Enter a whole number from 1 to 60\./);
    assert.match(html, /id="setting-field_photo_quality-error">Enter a number from 0\.4 to 0\.95\./);
    assert.match(html, /id="setting-business_days-error">Choose at least one business day\./);
    assert.match(html, /id="setting-staff_time_zone-error">Choose a time zone from the list\./);
    assert.match(html, /id="setting-notification_email-error">/);
    // What was typed stays in the form.
    assert.match(html, /value="http:\/\/insecure\.example\.org\/give"/);
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('inquiry_response_business_days'), 5);
    assert.equal(await settings.getSetting('online_giving_link'), null);
    const after = await db('audit_log').where({ action: 'settings.update' }).count({ n: '*' }).first();
    assert.equal(after.n, before.n);
  });

  test('a request that leaves a setting out leaves it unchanged', async () => {
    await postForm(admin.a, '/admin/settings', { field_upcoming_days: '21' }, { expect: 303 });
    settings.clearSettingsCache();
    const now = await settings.getSettings();
    assert.equal(now.field_upcoming_days, 21);
    assert.equal(now.show_example_data, true, 'a missing checkbox is not read as "off"');
    assert.equal(now.require_mfa_for_field, false);
    await postForm(admin.a, '/admin/settings', { field_upcoming_days: '14' }, { expect: 303 });
  });

  test('switching field sign-in codes off needs an explicit confirmation, and is audited (§4)', async () => {
    // Off by default (DECISIONS §44): turn it on first. That needs no confirmation,
    // because it only makes accounts safer.
    await postForm(admin.a, '/admin/settings', { ...DEFAULT_FORM, require_mfa_for_field: '1' }, { expect: 303 });
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('require_mfa_for_field'), true);
    const page = await admin.a.get('/admin/settings').expect(200);
    assert.match(page.text, /data-mfa-warning/);
    assert.match(page.text, /could then send entries and photos as that person/);

    const refused = await postForm(admin.a, '/admin/settings', { ...DEFAULT_FORM, require_mfa_for_field: '0' }, { expect: 422 });
    assert.match(decode(refused.text), /tick “I understand the risk”/);
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('require_mfa_for_field'), true);

    const ok = await postForm(admin.a, '/admin/settings', { ...DEFAULT_FORM, require_mfa_for_field: '0', confirm_mfa_off: '1' }, { expect: 303 });
    assert.equal(ok.headers.location, '/admin/settings');
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('require_mfa_for_field'), false);
    const [row] = await db('audit_log').where({ action: 'settings.update', entity_id: 'require_mfa_for_field' }).orderBy('id', 'desc');
    assert.deepEqual([row.before, row.after], [{ require_mfa_for_field: true }, { require_mfa_for_field: false }]);
    assert.equal(row.actor_user_id, admin.user.id);
    const flash = flashOf((await admin.a.get('/admin/settings').expect(200)).text);
    assert.match(decode(flash), /sign in with a password only/);

    // Back to the default (off) for the tests that follow.
    await postForm(admin.a, '/admin/settings', DEFAULT_FORM, { expect: 303 });
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('require_mfa_for_field'), false);
  });
});

// ---------------------------------------------------------------------------------

describe('the §6.4 accent rule (shared by the live check and the server)', () => {
  test('the default coral passes, with dark button words and a note about the light background', () => {
    const r = shared.checkAccent('#FF6B57');
    assert.equal(r.ok, true);
    assert.equal(r.hex, '#ff6b57');
    assert.equal(r.onAccent, '#2b0d07');
    assert.ok(r.ratios.paper < 3, 'coral is about 2.7:1 on paper (§6.4)');
    assert.equal(r.notes.length, 1);
  });

  test('colours are refused where the accent would be unreadable', () => {
    const codes = (c) => shared.checkAccent(c).problems.map((p) => p.code);
    assert.deepEqual(codes('#ffff00'), ['paper'], 'yellow vanishes on the light background');
    assert.deepEqual(codes('#ff6b58'), ['paper'], 'only the default itself is exempt');
    assert.deepEqual(codes('#000000'), ['deep'], 'black vanishes on the dark background');
    assert.deepEqual(codes('#1a8a7f'), ['text'], 'neither dark nor white words reach 4.5:1');
    assert.deepEqual(codes('teal'), ['format']);
    assert.deepEqual(codes(''), ['format']);
  });

  test('button words switch to white only when dark words would fall short', () => {
    assert.equal(shared.checkAccent('#c0392b').onAccent, '#ffffff');
    assert.equal(shared.checkAccent('#c0392b').ok, true);
    assert.equal(shared.checkAccent('#d9534f').onAccent, '#2b0d07');
    assert.equal(shared.checkAccent('#d9534f').ok, true);
    assert.equal(shared.normalizeHex('#F65'), '#ff6655');
  });

  test('ratios match WCAG and are shown rounded down', () => {
    assert.equal(shared.contrastRatio('#ffffff', '#000000'), 21);
    assert.equal(shared.formatRatio(2.96), '2.9:1');
    assert.equal(shared.formatRatio(4.5), '4.5:1');
  });
});

// Website → Brand and Navigation & footer are gone (brief §2.4): their words, logo and
// accent are edited in Website → Header & footer (tests/api/website-editor.test.js).

describe('Website → Emails (§8.6, §13)', () => {
  const SUBJECT = 'emails.inquiry_auto_reply.subject';
  const BODY = 'emails.inquiry_auto_reply.body';

  test('the token check finds unknown tokens, near misses and a dropped link', () => {
    const tokens = { name: { label: 'their name' }, link: { label: 'the link', url: true } };
    const r = shared.findTokenProblems({ subject: 'Hi {Name}', body: 'Hello {nmae}, see {link} {nmae}' }, tokens);
    assert.deepEqual(r.unknown, [
      { written: '{Name}', suggestion: '{name}' },
      { written: '{nmae}', suggestion: null },
    ]);
    assert.deepEqual(r.missing, []);
    assert.deepEqual(shared.findTokenProblems({ body: 'Hello {name}' }, tokens).missing, ['link']);
    assert.deepEqual(shared.findTokenProblems({ subject: '{name}', body: '{name} {link}' }, tokens), { unknown: [], missing: [] });
  });

  test('lists every §13 template and the shared footer', async () => {
    const res = await viewer.a.get('/admin/website/emails').expect(200);
    for (const t of email.EMAIL_TEMPLATES) assert.match(res.text, new RegExp(`href="/admin/website/emails/${t.key}"`));
    assert.match(res.text, /href="\/admin\/website\/emails\/common"/);
    await viewer.a.get('/admin/website/emails/no_such_email').expect(404);
  });

  test('shows the tokens as chips, and a preview with example words', async () => {
    const res = await editor.a.get('/admin/website/emails/staff_invite').expect(200);
    for (const chip of ['{inviter}', '{roles}', '{link}', '{expires}']) assert.ok(res.text.includes(`<span class="badge">${chip}</span>`), chip);
    assert.match(res.text, /data-token="link"/);
    assert.match(decode(res.text), /<strong>Subject:<\/strong> You're invited to the SRCA staff site/);
    assert.match(res.text, /\[who sent the invite\] has invited you/);
  });

  test('an unknown token holds the save with a warning; confirming saves it', async () => {
    const res = await postForm(editor.a, '/admin/website/emails/inquiry_auto_reply', { [SUBJECT]: 'Thanks, {Name}', action: 'save' }, { expect: 422 });
    const html = decode(res.text);
    assert.match(html, /\{Name\} is not something this email can fill in, so it would be sent exactly as typed\. Did you mean \{name\}\?/);
    assert.match(html, /name="accept_tokens" value="1"/);
    assert.match(html, /value="Thanks, \{Name\}"/, 'what was typed stays in the form');
    assert.equal(await draftText(SUBJECT), 'Thank you for contacting SRCA');

    await postForm(editor.a, '/admin/website/emails/inquiry_auto_reply', { [SUBJECT]: 'Thanks, {Name}', accept_tokens: '1', action: 'save' }, { expect: 303 });
    assert.equal(await draftText(SUBJECT), 'Thanks, {Name}');
    // Already confirmed words don't ask again on the next save.
    await postForm(editor.a, '/admin/website/emails/inquiry_auto_reply', { [SUBJECT]: 'Thanks, {Name}', [BODY]: 'Hello {name}, thank you.', action: 'save' }, { expect: 303 });
    await postForm(editor.a, '/admin/website/emails/inquiry_auto_reply', { action: 'discard' }, { expect: 303 });
    assert.equal(await draftText(SUBJECT), 'Thank you for contacting SRCA');
  });

  test('a message that drops its link is pointed out before saving', async () => {
    const res = await postForm(
      editor.a,
      '/admin/website/emails/staff_invite',
      { 'emails.staff_invite.body': 'Hello, you are invited. See you soon.', action: 'publish' },
      { expect: 422 },
    );
    assert.match(decode(res.text), /The message no longer includes \{link\} \(the link\), so the person would have no way to open it\./);
    assert.equal(await liveText('emails.staff_invite.body'), (await import('../../src/content/pages/emails.js')).TEMPLATES_BY_KEY.get('staff_invite').body);
  });

  test('words a template declares beyond its subject and message are on its own screen', async () => {
    const { DIGEST_LINES, replyStarterKey } = await import('../../src/content/pages/emails.js');
    const { settingsScreenFor } = await import('../../src/routes/admin/website-settings.js');
    const digest = await viewer.a.get('/admin/website/emails/overdue_digest').expect(200);
    assert.match(digest.text, /Lines in the list of overdue items/);
    for (const key of Object.values(DIGEST_LINES)) {
      assert.match(digest.text, new RegExp(`<input class="control" type="text" id="[^"]+" name="${key.replaceAll('.', '\\.')}"`), `${key} is a one-line field`);
      assert.equal(settingsScreenFor(key), `/admin/website/emails/overdue_digest#block-${key.replaceAll('.', '-')}`);
    }
    const reply = await viewer.a.get('/admin/website/emails/crm_reply').expect(200);
    assert.match(reply.text, /Starting texts for replies/);
    assert.match(reply.text, new RegExp(`<textarea[^>]+name="${replyStarterKey('giving_options').replaceAll('.', '\\.')}"`));

    // Saved and restored like the message itself.
    const line = DIGEST_LINES.inquiryLine;
    await postForm(editor.a, '/admin/website/emails/overdue_digest', { [line]: '- #{inquiry_number}, due {reply_due}', action: 'save' }, { expect: 303 });
    assert.equal(await draftText(line), '- #{inquiry_number}, due {reply_due}');
    await postForm(editor.a, '/admin/website/emails/overdue_digest', { action: 'discard' }, { expect: 303 });
  });

  test('published words are what the next email uses', async () => {
    await postForm(admin.a, '/admin/website/emails/inquiry_auto_reply', { [SUBJECT]: 'Thanks for writing, {name}', action: 'publish' }, { expect: 303 });
    const out = await email.renderEmail('inquiry_auto_reply', { name: 'Sam' });
    assert.equal(out.subject, 'Thanks for writing, Sam');
  });
});

// ---------------------------------------------------------------------------------

// Live pages' "sections still need SRCA’s own words" checklist and Needs review's
// website-drafts line went with those screens (brief §2.4, §2.13); the Website page
// list and the Dashboard take over (website-editor.test.js covers the page list).
